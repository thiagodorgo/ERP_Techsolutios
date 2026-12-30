import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { sealReceipt } from "./helpers/cutover-package-evidence.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";

process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { prepareCutoverPorts, readDryRunArguments, runCutoverCommand } = await import("../scripts/legacy-import/cutover.js");
const { loadCutoverPorts, measureWriterCoverage } = await import("../scripts/legacy-import/cutover-origins.js");
const { InMemoryLegacyReconciliationRepository } = await import("../src/modules/legacy-import/reconciliation.repository.js");
const { LegacyReconciliationService } = await import("../src/modules/legacy-import/reconciliation.service.js");
const { LEGACY_RECONCILIATION_M06_VERSION } = await import("../src/modules/legacy-import/reconciliation.types.js");

const sha = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const tenantId = "d5495f78-867c-436a-958c-396219308b50";
const batchId = "1d13a582-dbd9-4838-b2dd-6bbb06570b11";
const snapshotBytes = Buffer.from("conteudo-final");
const manifestBytes = Buffer.from("manifesto-final");
const backupBytes = Buffer.from("copia-inventada");
const identity = {
  batch_ref: batchId, snapshot_sha256: sha(snapshotBytes), manifest_sha256: sha(manifestBytes),
  approved_head: "c".repeat(40), contract_version: "1", transformer_version: "v1",
};
const scope = { organization_ref: "organization-a", ...identity };
const at = "2026-12-29T15:00:00.000Z";
let folder = "";
before(async () => { folder = await mkdtemp(join(tmpdir(), "erp-origins-")); });
after(async () => { await rm(folder, { recursive: true, force: true }); });

function integrity<T extends object>(payload: T) { return { ...payload, integrity_sha256: sha(JSON.stringify(payload)) }; }
const capability = (module: string) => integrity({
  module, contract_version: "1", test_run: "ci-test", ci_run: "ci-run", source_count: "1", target_count: "1", held_count: "0",
  structure_only_count: "0", money_difference_cents: "0", blocking_issues: 0,
  decision_refs: ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2", "D-DONO-0712-M14-MIDIA-PRAZO"], capability_id: module,
  kind: "acceptance", status: "passed", snapshot_sha256: identity.snapshot_sha256, approved_head: identity.approved_head,
  transformer_version: "v1", head_reachable: true, current: true,
});
const rollback = (mode: string) => integrity({
  contract_version: "1", mode, batch_ref: batchId, snapshot_sha256: identity.snapshot_sha256, approved_head: identity.approved_head,
  started_at: at, finished_at: at, status: "passed", source_frozen: true, other_organizations_unchanged: true,
  captured_new_events: "2", replayed_new_events: "2", missing_events: "0", money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0",
});
const zero = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
const table = (sourceTable: string, keys: string[]) => ({ sourceTable, sourceKeys: keys, preservedKeys: keys, heldKeys: [], structureOnlyKeys: [] });
const ledger = {
  batchId, tables: [table("financeiro", ["f1"])],
  money: [{ settlementKey: "s1", recordClass: "production", group: { process: "p1", account: "a1", month: "2026-12", beneficiary: "b1" }, source: zero, target: zero }],
  fiscal: [{ documentKey: "n1", type: "nfe", series: "1", status: "issued", sourceCount: 1, targetCount: 1 }], media: [], parity: [],
};
const run = (execution_ref: string) => ({
  execution_ref, snapshot_sha256: identity.snapshot_sha256, contract_version: "1", transformer_version: "v1",
  counts: { rows: "1" }, totals: { cents: "0" }, rejections: {},
});
const counts = { tenants: 2, users: 5, rls_policies: 300, tables: 400 };
const rehearsal = (kind: string, ref: string, started_at: string, finished_at: string) => sealReceipt({
  ...scope, status: "passed", kind, execution_ref: ref, started_at, finished_at, restore_seconds: 61, post_open_seconds: 62,
  measurements: { phase_durations_ms: [100, 200, 300, 100, 100, 100, 100] },
});
const flows = Array.from({ length: 89 }, (_, i) => `flow-${i + 1}`);

const contents: Record<string, unknown> = {
  writeFreezeProbe: { started_at_utc: at, finished_at_utc: "2026-12-29T15:01:00.000Z", write_attempts: 3, refused_attempts: 3,
    content_before_sha256: "1".repeat(64), content_after_sha256: "1".repeat(64) },
  mediaManifest: [{ reference_id: "media-1", indispensable: true, status: "stored" }],
  optionalMediaRequests: { requests: [] },
  reconciliation: ledger,
  acceptanceRehearsal: { kind: "acceptance", started_at_utc: "2026-12-29T12:00:00.000Z", first_rehearsal: run("ensaio-1"),
    second_rehearsal: run("ensaio-2"), receipts: Array.from({ length: 13 }, (_, i) => capability(`M${String(i + 1).padStart(2, "0")}`)) },
  flowInventory: flows, flowResults: flows.map((flow_id) => ({ flow_id, outcome: "passed" })),
  screenAcceptance: ["T5", "T7"].map((screen) => ({ screen, response_status: 200, accepted_at_utc: at })),
  rollbackReceipts: [rollback("pre_open"), rollback("post_open")],
  rehearsalWindow: { tests_and_acceptance_ms: 10, agreed_window_ms: 460 },
  areaRoster: [{ area: "operations", responsible_ref: "area-1" }],
  approvalRegister: { area_approvals: [{ area: "operations", accepted: true, responsible_ref: "area-1", at_utc: at }],
    administrator_ref: "admin-1", administrative_record: { accepted: true, responsible_ref: "admin-1", at_utc: at } },
  keyRotation: { old_key_refused: true, confirmed_at_utc: "2026-12-27T12:00:00.000Z", responsible_ref: "tecnico-1" },
  publicEvidence: [{ snapshot_sha256: identity.snapshot_sha256, status: "ready" }],
  financialEvidence: finalEvidenceFor(identity, batchId),
};
const receipts: Record<string, unknown> = {
  technicalReceipt: rehearsal("technical", "ensaio-1", "2026-12-28T12:00:00.000Z", "2026-12-28T13:00:00.000Z"),
  acceptanceReceipt: rehearsal("acceptance", "ensaio-2", "2026-12-29T12:00:00.000Z", "2026-12-29T13:00:00.000Z"),
  restoreReceipt: sealReceipt({ ...scope, status: "passed", backup_bytes: backupBytes.length, backup_sha256: sha(backupBytes),
    restored_sha256: sha(backupBytes), expected_counts: counts, restored_counts: counts }),
};

let files = 0;
async function save(value: unknown): Promise<string> {
  const path = join(folder, `${++files}.json`);
  await writeFile(path, value instanceof Uint8Array ? value : JSON.stringify(value));
  return path;
}
type Files = { contents?: Record<string, unknown>; receipts?: Record<string, unknown>; bytes?: Record<string, Uint8Array | undefined> };
async function index(change: Files = {}) {
  const entries: [string, unknown][] = [
    ...Object.entries({ snapshot: snapshotBytes, manifest: manifestBytes, backup: backupBytes, ...change.bytes }),
    ...Object.entries({ ...receipts, ...change.receipts }),
    ...Object.entries({ ...contents, ...change.contents }).map(([name, content]) => [name, content && { identity, content }] as [string, unknown]),
  ];
  const paths = await Promise.all(entries.filter(([, value]) => value !== undefined).map(async ([name, value]) => [name, await save(value)] as const));
  return save(Object.fromEntries(paths));
}

type Database = { reconciled?: string; mode?: string; active?: bigint; issues?: unknown[]; versions?: string[]; parity?: unknown[]; state?: object };
const witnessed = finalEvidenceFor(identity, batchId).reconciliationWitness.integritySha256;
async function client({ reconciled = witnessed, mode = "FROZEN_FOR_LOAD", active = 0n, issues = [], versions, parity, state = {} }: Database = {}) {
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new LegacyReconciliationService(repository);
  const empty = { batchId, money: [], fiscal: [], media: [], parity: [] };
  await service.generate(tenantId, null, { ...empty, tables: [table("veiculos_apresentar", ["p1"])] });
  await service.generate(tenantId, null, { ...empty, tables: [table("m06:leilao_nome:trabalho", ["a1"])], reportVersion: LEGACY_RECONCILIATION_M06_VERSION });
  const row = { ...identity, import_batch_id: batchId, phase: "BEFORE_OPEN", operational_mode: mode, t0: mode === "PREPARING" ? null : at,
    prepared_at: new Date(at), observed_at: new Date(at), policy_version: 2, rehearsal_measurement: null, ...state };
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw(sql: TemplateStringsArray) {
      const text = sql.join("?");
      return text.includes("legacy_cutover_admissions") ? [{ active }] : text.includes("legacy_cutover_states") ? [row] : [];
    },
    legacyCutoverState: { findFirst: async () => ({ import_batch_id: batchId }) },
    legacyImportIssue: { findMany: async ({ where }: { where: unknown }) => {
      assert.deepEqual(where, { tenant_id: tenantId, import_batch_id: batchId });
      return issues;
    } },
    legacyReconciliationResult: { findFirst: async ({ where }: { where: { integrity_sha256: string } }) => {
      assert.deepEqual(where, { tenant_id: tenantId, import_batch_id: batchId, integrity_sha256: where.integrity_sha256 });
      return where.integrity_sha256 === reconciled ? { id: "result" } : null;
    }, findMany: async () => parity ?? ["map_integrity", "field_parity"].map((dimension) => ({
      dimension, integrity_sha256: "9".repeat(64), result: { status: "ok", acervo: 2, compared: 2, held: 0, differences: [] },
    })) },
    legacyImportBatch: { findFirst: async () => ({ state: "done", reconciliation_results: await repository.list(tenantId, batchId),
      checkpoint: { expectedReconciliationVersions: versions ?? ["legacy_reconciliation@1", LEGACY_RECONCILIATION_M06_VERSION] } }) },
  };
  return { $transaction: (work: (tx: unknown) => unknown) => work(tx) } as never;
}
const request = { tenantId, stage: "opening" as const, identity, expectedPhase: "BEFORE_OPEN" as const };
async function report(change: Files = {}, database: Database = {}, covered = true) {
  const ports = await prepareCutoverPorts(request, await index(change), async (head) => head === identity.approved_head && covered);
  return runCutoverCommand(await client(database), request, ports);
}

test("com a trava tomada, os dezoito portões e o parecer financeiro, o ensaio seco chega a ready", async () => {
  const result = await report();
  assert.deepEqual(result.blockers, []);
  assert.equal(result.status, "ready");
  assert.equal(result.summary?.status, "ready");
  assert.equal(Object.values(result.gates).filter(({ passed }) => passed).length, 18);
  assert.equal(result.summary?.source_count, "1", "as contagens públicas são as da carga, não as do arquivo");
});

test("sem a trava dos escritores o relatório recusa, mesmo com todas as origens", async () => {
  const cases: [string, Database, boolean][] = [
    ["cobertura dos escritores não medida", {}, false],
    ["organização ainda em preparação", { mode: "PREPARING" }, true],
    ["trabalho admitido ainda em curso", { active: 1n }, true],
    ["estado de outro pacote", { state: { approved_head: "d".repeat(40) } }, true],
  ];
  for (const [name, database, covered] of cases) {
    const result = await report({}, database, covered);
    assert.equal(result.status, "blocked", name);
    assert.ok(result.blockers.includes("write_lock_missing"), name);
    assert.equal(result.gates.gate_01.passed, false, "sem a trava nenhuma origem é lida");
  }
  const withoutPorts = await runCutoverCommand(await client(), request);
  assert.ok(withoutPorts.blockers.includes("write_lock_missing"));
});

test("cada um dos dezoito portões, sozinho, impede o ready", async () => {
  const without = (name: string): Files => ({ contents: { [name]: undefined } });
  const cases: Record<string, [Files, Database?]> = {
    gate_01: [without("writeFreezeProbe")], gate_02: [{ bytes: { snapshot: undefined } }],
    gate_03: [{ contents: { reconciliation: { ...ledger, money: [] } } }],
    gate_04: [{ contents: { reconciliation: { ...ledger, fiscal: [] } } }],
    gate_05: [{}, { versions: ["legacy_reconciliation@1"] }], gate_06: [without("mediaManifest")],
    gate_07: [without("optionalMediaRequests")], gate_08: [{}, { issues: [{ id: "issue-1", severity: "review", state: "open" }] }],
    gate_09: [without("flowResults")], gate_10: [without("screenAcceptance")], gate_11: [{ bytes: { backup: undefined } }],
    gate_12: [without("rollbackReceipts")], gate_13: [without("acceptanceRehearsal")], gate_14: [without("rehearsalWindow")],
    gate_15: [without("approvalRegister")], gate_16: [without("keyRotation")], gate_17: [without("publicEvidence")],
    gate_18: [{ receipts: { acceptanceReceipt: undefined } }],
  };
  assert.equal(Object.keys(cases).length, 18);
  for (const [gate, [change, database]] of Object.entries(cases)) {
    const result = await report(change, database);
    assert.equal(result.status, "blocked", gate);
    assert.equal(result.gates[gate as "gate_01"].passed, false, gate);
    assert.ok(!result.blockers.includes("write_lock_missing"), gate);
  }
});

test("congelamento, chave antiga e efeitos externos são conferidos pelo conteúdo, não pela presença", async () => {
  const probe = contents.writeFreezeProbe as object;
  const rotation = contents.keyRotation as object;
  const wrong: [string, Files][] = [
    ["gate_01", { contents: { writeFreezeProbe: { ...probe, refused_attempts: 2 } } }],
    ["gate_01", { contents: { writeFreezeProbe: { ...probe, write_attempts: 0, refused_attempts: 0 } } }],
    ["gate_01", { contents: { writeFreezeProbe: { ...probe, content_after_sha256: "2".repeat(64) } } }],
    ["gate_01", { contents: { writeFreezeProbe: { ...probe, finished_at_utc: at } } }],
    ["gate_16", { contents: { keyRotation: { ...rotation, old_key_refused: false } } }],
    ["gate_16", { contents: { keyRotation: { ...rotation, confirmed_at_utc: "2026-12-28T12:00:00.000Z" } } }],
    ["gate_16", { contents: { keyRotation: { ...rotation, first_rehearsal: { execution_ref: "ensaio-1", started_at_utc: "2027-01-01T00:00:00.000Z" },
      confirmed_at_utc: "2026-12-28T18:00:00.000Z" } } }],
    ["gate_16", { receipts: { technicalReceipt: rehearsal("technical", "outro", "2026-12-28T12:00:00.000Z", "2026-12-28T13:00:00.000Z") } }],
    ["gate_18", { receipts: { acceptanceReceipt: rehearsal("acceptance", "outro", "2026-12-29T12:00:00.000Z", "2026-12-29T13:00:00.000Z") } }],
    ["gate_11", { bytes: { backup: Buffer.from("outra copia") } }],
  ];
  for (const [gate, change] of wrong) {
    const result = await report(change);
    assert.equal(result.gates[gate as "gate_01"].passed, false, JSON.stringify(change));
    assert.equal(result.status, "blocked");
  }
});

test("o que o ERP mede vem do banco: pendência bloqueante, paridade ausente e medição guardada", async () => {
  const blocking = await report({}, { issues: [{ id: "issue-1", severity: "blocking", state: "open" }] });
  assert.equal(blocking.gates.gate_08.passed, false);
  const accepted = await report(
    { contents: { issueApprovals: [{ issue_id: "issue-1", written: true, responsible_ref: "area-1", deadline_utc: "2099-01-01T00:00:00.000Z" }] } },
    { issues: [{ id: "issue-1", severity: "review", state: "open" }] });
  assert.equal(accepted.status, "ready");
  assert.ok((await report({}, { parity: [] })).blockers.includes("m10_parity_missing"));
  const mixed = ["map_integrity", "field_parity"].map((dimension, i) => ({
    dimension, integrity_sha256: String(i).repeat(64), result: { status: "ok", acervo: 1, compared: 1, held: 0 },
  }));
  assert.ok((await report({}, { parity: mixed })).blockers.includes("m10_parity_missing"),
    "duas gerações de paridade não valem como uma");
  const stored = { execution_ref: "guardado", phase_durations_ms: [1], tests_and_acceptance_ms: 1, agreed_window_ms: 9 };
  const kept = await report({}, { state: { rehearsal_measurement: stored } });
  assert.ok(kept.blockers.includes("rehearsal_measurement_execution_mismatch"), "a medição já guardada prevalece sobre o recibo");
});

test("sem evidência financeira conferida a abertura segue bloqueada; parecer pronto não vale", async () => {
  const pending = finalEvidenceFor(identity, batchId);
  pending.gatewayProbe.credentialRemoved = false;
  for (const financialEvidence of [undefined, { overall: "ready", blockers: [] }, pending]) {
    const result = await report({ contents: { financialEvidence } });
    assert.deepEqual(result.blockers, ["financial_gate_blocked"]);
  }
  assert.deepEqual((await report({}, { reconciled: "0".repeat(64) })).blockers, ["financial_gate_blocked"],
    "a conciliação citada precisa estar gravada no banco");
});

test("índice com nome desconhecido, arquivo ausente, outra identidade ou recibo adulterado para o comando", async () => {
  const load = (value: unknown) => loadCutoverPorts(value, identity);
  await assert.rejects(load({ m10Parity: await save({}) }), { reason: "cutover_origins_index_invalid" });
  await assert.rejects(load([]), { reason: "cutover_origins_index_invalid" });
  await assert.rejects(load({ snapshot: join(folder, "nao-existe") }), { reason: "cutover_origin_unreadable" });
  await assert.rejects(load({ financialEvidence: await save({ identity: { ...identity, approved_head: "d".repeat(40) }, content: {} }) }),
    { reason: "cutover_origin_identity_mismatch" });
  const receipt = { ...(receipts.acceptanceReceipt as object), restore_seconds: 1 };
  await assert.rejects(load({ acceptanceReceipt: await save(receipt) }), { reason: "cutover_origin_receipt_invalid" });
});

test("a cobertura dos escritores exige o código aprovado, sem alteração, e as guardas verdes", async () => {
  const measure = (change: { head?: string; status?: string; guards?: number } = {}) => {
    const commands: string[] = [];
    return measureWriterCoverage(identity.approved_head, async (_command, [first, ...rest]) => {
      commands.push(first!);
      if (first === "rev-parse") return { code: 0, stdout: `${change.head ?? identity.approved_head}\n` };
      if (first === "status") return { code: 0, stdout: change.status ?? "" };
      assert.ok(rest.some((arg) => arg.includes("legacy-cutover-boundaries.guard")) && rest.some((arg) => arg.includes("legacy-cutover-writer-map")));
      return { code: change.guards ?? 0, stdout: "" };
    });
  };
  assert.equal(await measure(), true);
  assert.equal(await measure({ head: "d".repeat(40) }), false);
  assert.equal(await measure({ status: " M src/app.ts\n" }), false);
  assert.equal(await measure({ guards: 1 }), false);
});

test("o comando lê --origins e --record nesta ordem e recusa opção solta", () => {
  assert.deepEqual(readDryRunArguments(["--dry-run", "a"]), { request: "a", origins: undefined, recording: undefined });
  assert.deepEqual(readDryRunArguments(["--dry-run", "a", "--origins", "b"]), { request: "a", origins: "b", recording: undefined });
  assert.deepEqual(readDryRunArguments(["--dry-run", "a", "--origins", "b", "--record", "c", "d", "e"]),
    { request: "a", origins: "b", recording: ["c", "d", "e"] });
  for (const args of [["--dry-run"], ["--dry-run", "a", "b"], ["--dry-run", "a", "--origins"], ["--dry-run", "a", "--origins", "--record"],
    ["--dry-run", "a", "--record", "c", "d"], ["--dry-run", "a", "--record", "c", "d", "e", "--origins", "b"], ["--execute", "a"]]) {
    assert.equal(readDryRunArguments(args), undefined, args.join(" "));
  }
});
