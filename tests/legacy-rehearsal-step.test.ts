import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import { recordRehearsal } from "../src/modules/legacy-import/operational-evidence.js";
import { dryRehearsalPhases } from "../src/modules/legacy-import/rehearsal.service.js";
import {
  compareLoadFingerprints, FINGERPRINT_TABLES, readLoadFingerprint, runLoadFingerprint, type LoadFingerprint,
} from "../scripts/legacy-import/load-fingerprint.js";
import {
  batchesReconciled, postLocalLoad, readExternalEffects, runRehearsalStep, type RehearsalStepPorts,
} from "../scripts/legacy-import/rehearsal-step.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const identity = {
  batch_ref: "batch-a", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const config = {
  organization_ref: "organization-a", tenantId, snapshot_path: "retrato", manifest_path: "manifesto", work_folder: "pasta",
  api_url: "http://127.0.0.1:3000", yards: ["7", "9"], restore_request: "restauracao.json",
  return_people: { platform: tenantId, group: batchId, finance: "33333333-3333-4333-8333-333333333333" }, technical_confirmation: "confirmacao.json",
  financial_evidence: "financeiro.json",
};
const context = (step: string) => ({ organization_ref: "organization-a", execution_ref: "execution-a", identity, step });
const fingerprint = (change: Partial<LoadFingerprint> = {}) => ({
  ...Object.fromEntries(Object.keys(FINGERPRINT_TABLES).map((table) => [table, { rows: "2", cents: "1000", sha256: "d".repeat(64) }])),
  ...change,
}) as LoadFingerprint;

function ports(change: Partial<RehearsalStepPorts> = {}) {
  const saved = new Map<string, unknown>();
  let clock = 0;
  const value: RehearsalStepPorts = {
    measureFile: async (path) => ({ sha256: path === "retrato" ? "a".repeat(64) : "b".repeat(64) }),
    readEffects: async () => ({ payout: 0, billing: 3 }),
    loadYard: async () => ({ batchId, state: "done", rowsRead: "500" }),
    readFingerprint: async () => fingerprint(),
    readDatabaseBytes: async () => "900",
    readReconciled: async () => true,
    restore: async () => ({}),
    runReturn: async () => ({ status: "passed", reason: null, captured: 0, replayed: 0, differences: [], otherOrganizations: 1 }),
    readVolume: async () => ({ media_bytes: "50", database_bytes: "800", rejections: { TEST_ROW: "4" } }),
    save: async (name, item) => { assert.ok(!saved.has(name)); saved.set(name, item); },
    load: async (name) => { assert.ok(saved.has(name)); return saved.get(name); },
    now: () => (clock += 1000),
    clock: () => new Date(clock += 1000).toISOString(),
    ...change,
  };
  return { value, saved };
}
const run = (step: string, port: RehearsalStepPorts) => runRehearsalStep(config, context(step), port) as Promise<{ status?: string }>;

test("carga repetida igual aprova; criou, apagou, mexeu em dinheiro ou em conteúdo reprova com motivo", async () => {
  assert.deepEqual(compareLoadFingerprints(fingerprint(), fingerprint()), []);
  const item = { rows: "2", cents: "1000", sha256: "d".repeat(64) };
  const cases = [
    [{ ...item, rows: "3" }, /duplicação/], [{ ...item, rows: "1" }, /apagou/],
    [{ ...item, cents: "1001" }, /alterou dinheiro/], [{ ...item, sha256: "e".repeat(64) }, /conteúdo alterado/],
  ] as const;
  for (const [changed, reason] of cases) {
    const lines = compareLoadFingerprints(fingerprint(), fingerprint({ financial_entries: changed }));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.table, "financial_entries");
    assert.match(lines[0]!.reason, reason);
    let reads = 0;
    const { value, saved } = ports({ readFingerprint: async () => (reads++ ? fingerprint({ financial_entries: changed }) : fingerprint()) });
    assert.equal((await run("load", value)).status, "failed");
    assert.deepEqual(saved.get("load-differences"), lines);
  }
  assert.throws(() => compareLoadFingerprints({}, fingerprint()), /fingerprint_invalid/);
  assert.throws(() => compareLoadFingerprints(fingerprint(), { ...fingerprint(), payout_holds: undefined }), /fingerprint_invalid/);
});

test("a carga roda duas vezes na ordem dos pátios; lote novo na repetição ou carga incompleta reprova", async () => {
  const calls: string[] = [];
  const good = ports({ loadYard: async (yard) => { calls.push(yard); return { batchId, state: "done", rowsRead: "500" }; } });
  assert.equal((await run("load", good.value)).status, "passed");
  assert.deepEqual(calls, ["7", "9", "7", "9"]);
  assert.equal((good.saved.get("load") as { rows_read: string }).rows_read, "1000");

  let turn = 0;
  const other = ports({ loadYard: async () => ({ batchId: turn++ < 2 ? batchId : tenantId, state: "done", rowsRead: "1" }) });
  assert.equal((await run("load", other.value)).status, "failed");
  await assert.rejects(run("load", ports({ loadYard: async () => ({ batchId, state: "paused", rowsRead: "1" }) }).value), /rehearsal_load_incomplete/);
});

test("retrato ou manifesto diferente do aprovado reprova a origem congelada", async () => {
  assert.equal((await run("source_frozen", ports().value)).status, "passed");
  assert.equal((await run("source_frozen", ports({ measureFile: async () => ({ sha256: "a".repeat(64) }) }).value)).status, "failed");
});

test("envio novo, ou fila que não foi medida no início, reprova a ausência de efeito externo", async () => {
  for (const [after, status] of [[{ payout: 0, billing: 3 }, "passed"], [{ payout: 1, billing: 3 }, "failed"], [{ payout: 0 }, "failed"], [{ payout: 0, outra: 3 }, "failed"]] as const) {
    let reads = 0;
    const { value } = ports({ readEffects: async () => (reads++ ? after as never : { payout: 0, billing: 3 }) });
    await run("source_frozen", value);
    assert.equal((await run("external_effects", value)).status, status);
  }
});

test("cada volta roda a sua fase, e a reprovada guarda o motivo na pasta de trabalho", async () => {
  const asked: string[] = [];
  const good = ports({ runReturn: async (phase) => { asked.push(phase); return { status: "passed", reason: null, captured: 0, replayed: 0, differences: [], otherOrganizations: 1 }; } });
  for (const step of ["return_pre_open", "return_post_open"]) {
    assert.equal((await run(step, good.value)).status, "passed");
    const record = { status: "failed", reason: "return_changed_data", captured: 2, replayed: 0, differences: [], otherOrganizations: 1 } as const;
    const bad = ports({ runReturn: async () => record });
    assert.equal((await run(step, bad.value)).status, "failed");
    assert.deepEqual(bad.saved.get(step), { ...record, proof: null });
    assert.equal(bad.saved.has("rollback-receipts"), false);
    // Retrato trocado no disco: a volta nem começa.
    const swapped = ports({ measureFile: async () => ({ sha256: "9".repeat(64) }), runReturn: async () => assert.fail("não podia rodar") });
    assert.equal((await run(step, swapped.value)).status, "failed");
  }
  assert.deepEqual(asked, ["return_pre_open", "return_post_open"]);
  const { identity: bound, content } = good.saved.get("rollback-receipts") as { identity: unknown; content: unknown[] };
  assert.deepEqual(bound, identity);
  assert.deepEqual(content.map((proof, index) => validateRollbackProof(proof, index ? "post_open" : "pre_open").status), ["passed", "passed"]);
});

test("pedido com campo a mais, organização trocada, pátio repetido ou fase desconhecida é recusado", async () => {
  const { value } = ports();
  for (const changed of [{ ...config, seconds: 1 }, { ...config, organization_ref: "outra" }, { ...config, yards: ["7", "7"] }, { ...config, yards: [] }, { ...config, tenantId: "x" },
    { ...config, return_people: { ...config.return_people, group: tenantId } }, { ...config, return_people: { platform: tenantId } }, { ...config, technical_confirmation: "" }]) {
    await assert.rejects(runRehearsalStep(changed, context("load"), value), /rehearsal_step_request_invalid/);
  }
  await assert.rejects(runRehearsalStep(config, context("open"), value), /rehearsal_step_request_invalid/);
});

test("as sete fases e a sonda produzem o recibo do ensaio", async () => {
  const { value } = ports();
  const command = Object.fromEntries(dryRehearsalPhases.map((phase) => [phase, ["passo"]]));
  let elapsed = 0;
  const receipt = await recordRehearsal("technical", {
    scope: { organization_ref: "organization-a", ...identity }, execution_ref: "execution-a", phases: command, probe: ["passo"],
  }, undefined, {
    clock: { startedAt: () => new Date("2026-12-30T12:00:00.000Z"), elapsed: () => (elapsed += 1000) },
    run: async (_command, received) => JSON.parse(JSON.stringify(await runRehearsalStep(config, received, value))),
  });
  const { measurements } = receipt as unknown as { measurements: Record<string, unknown> };
  assert.deepEqual([measurements.media_bytes, measurements.peak_disk_bytes, measurements.throughput_per_second], ["50", "950", "1000"]);
});

test("toda leitura leva a organização pedida e nenhuma grava", async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  await readLoadFingerprint({ $queryRaw: (async (query: { sql: string; values: unknown[] }) => {
    queries.push(query);
    return [{ rows: "0", cents: "0", content: "" }];
  }) as never }, tenantId);
  assert.equal(queries.length, Object.keys(FINGERPRINT_TABLES).length);
  for (const { sql, values } of queries) {
    assert.match(sql, /WHERE item\.tenant_id = \?::uuid$/);
    assert.deepEqual(values, [tenantId]);
    assert.doesNotMatch(sql, /insert|delete|update /i);
  }
  const wheres: Record<string, unknown>[] = [];
  const seen = <T>(value: T) => async ({ where }: { where: Record<string, unknown> }) => { wheres.push(where); return value; };
  // Uma linha com duas tentativas: a soma vê o reenvio que a contagem de linhas esconderia.
  const tx = new Proxy({}, { get: () => ({ count: seen(0), aggregate: seen({ _sum: { attempts: 2, dispatch_generation: 2 } }) }) });
  const effects = await readExternalEffects(tx as never, tenantId);
  assert.deepEqual([effects.payout, effects.billing, effects.service_invoice, effects.auction_mail], [2, 2, 2, 0]);
  assert.equal(wheres.length, 9);
  assert.ok(wheres.every((where) => where.tenant_id === tenantId));
});

test("conciliação ausente, pendente ou de lote inacabado não aprova", async () => {
  const batch = (value: unknown) => batchesReconciled({ legacyImportBatch: { async findFirst({ where }: { where: unknown }) {
    assert.deepEqual(where, { tenant_id: tenantId, id: batchId });
    return value;
  } } } as never, tenantId, identity, [batchId]);
  const row = { status: "ready" };
  assert.equal(await batch({ state: "done", checkpoint: {}, reconciliation_results: [row] }), true);
  for (const value of [null, { state: "done", checkpoint: {}, reconciliation_results: [] }, { state: "paused", checkpoint: {}, reconciliation_results: [row] },
    { state: "done", checkpoint: {}, reconciliation_results: [row, { status: "blocked" }] },
    { state: "done", checkpoint: { expectedReconciliationVersions: ["outra"] }, reconciliation_results: [row] }]) {
    assert.equal(await batch(value), false);
  }
});

test("a carga só fala com a API desta máquina, com a sessão informada", async () => {
  for (const url of ["https://127.0.0.1", "http://exemplo.com.br", "http://10.0.0.1:3000"]) {
    assert.throws(() => postLocalLoad(url, "sessao", "7"), /rehearsal_api_not_local/);
  }
  assert.throws(() => postLocalLoad("http://127.0.0.1:1", undefined, "7"), /rehearsal_api_token_required/);
  const received: unknown[] = [];
  let status = 200;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push([request.url, request.headers.authorization, JSON.parse(body)]);
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ data: { batchId, state: "done", rowsRead: "3", extra: 1 } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.deepEqual(await postLocalLoad(url, "sessao", "7"), { batchId, state: "done", rowsRead: "3" });
    assert.deepEqual(received, [["/api/v1/legacy-import/run", "Bearer sessao", { targetYardLegacyId: "7", dryRun: false }]]);
    status = 409;
    await assert.rejects(postLocalLoad(url, "sessao", "7"), /rehearsal_load_refused/);
  } finally {
    server.close();
  }
});

test("o retrato recusa produção e banco de outra máquina", async () => {
  await assert.rejects(runLoadFingerprint(["--measure", "a", "b"], { NODE_ENV: "production" }), /evidence_production_forbidden/);
  await assert.rejects(runLoadFingerprint(["--measure", "a", "b"], { DATABASE_URL: "postgresql://u:p@banco.exemplo.com/erp" }), /evidence_database_not_disposable/);
  await assert.rejects(runLoadFingerprint(["--apply", "a", "b"], {}), /fingerprint_usage/);
});
