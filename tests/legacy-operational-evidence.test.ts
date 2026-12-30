import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sealCutoverPackage, verifyCutoverPackage } from "../src/modules/legacy-import/cutover-package.js";
import { recordFinalDryRun, recordMeasuredRestore, recordRehearsal } from "../src/modules/legacy-import/operational-evidence.js";
import { dryRehearsalPhases } from "../src/modules/legacy-import/rehearsal.service.js";
import {
  countOutboundCalls, feedFile, measureFile, readLocalDatabase, recordEvidence, resolveReceiptDestination, writeReceipt,
} from "../scripts/legacy-import/operational-evidence.js";
import { sealReceipt } from "./helpers/cutover-package-evidence.js";

const scope = {
  organization_ref: "organization-a", batch_ref: "batch-a", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const { organization_ref: _organization, ...identity } = scope;
const counts = { tenants: 2, users: 5, rls_policies: 300, tables: 400 };
const repository = fileURLToPath(new URL("..", import.meta.url));
let folder = "";
before(async () => { folder = await mkdtemp(join(tmpdir(), "erp-evidence-")); });
after(async () => { await rm(folder, { recursive: true, force: true }); });

function clock(start: string) {
  let now = 0;
  return { startedAt: () => new Date(start), elapsed: () => now, advance: (ms: number) => { now += ms; } };
}
const plan = (execution_ref: string) => ({
  scope, execution_ref, probe: ["probe"], phases: Object.fromEntries(dryRehearsalPhases.map((phase) => [phase, [phase]])),
});
const probe = { media_bytes: "1", peak_disk_bytes: "1", throughput_per_second: "1", rejections: {} };
function rehearsal(kind: "technical" | "acceptance", ref: string, start: string, technical?: unknown, change: object = {}, request: object = plan(ref)) {
  const time = clock(start);
  const steps: string[] = [];
  const result = recordRehearsal(kind, request, technical, {
    clock: time,
    async run([command], { step, ...context }) {
      assert.equal(command, step);
      steps.push(step);
      time.advance(step === "restore" ? 61_000 : step === "return_post_open" ? 2_500 : 10);
      return step === "probe" ? probe : { ...context, phase: step, status: "passed", ...change };
    },
  });
  return Object.assign(result, { steps });
}
const restorePorts = (change: object = {}) => {
  const time = clock("2026-12-28T10:00:00.000Z");
  return {
    clock: time, measureBackup: async () => ({ bytes: 9, sha256: "1".repeat(64) }), countSource: async () => counts,
    countRestoreTables: async () => 0, restore: async () => { time.advance(5_000); return "1".repeat(64); },
    countRestored: async () => ({ ...counts }), ...change,
  };
};
const restoreRequest = { scope, backup_path: "copia.dump" };

function rollbackProof(mode: string) {
  const payload = {
    ...scope, mode, status: "passed", started_at: "2027-01-02T03:00:00.000Z", finished_at: "2027-01-02T03:02:00.000Z",
    source_frozen: true, other_organizations_unchanged: true, captured_new_events: "0", replayed_new_events: "0", missing_events: "0",
    money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0",
  };
  return { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}
async function pendingPackage() {
  const technical = await rehearsal("technical", "ensaio-1", "2026-12-28T12:00:00.000Z");
  const acceptance = await rehearsal("acceptance", "ensaio-2", "2026-12-29T12:00:00.000Z", technical);
  const restore = await recordMeasuredRestore(restoreRequest, restorePorts());
  const proof = (measured: string) => sealReceipt({ ...scope, status: "passed", measured });
  const input = {
    identity: scope, acceptance_rehearsal: acceptance, restore, comparison: { ...scope, consistent: true, differences: [] },
    rollback_pre_open: rollbackProof("pre_open"), rollback_post_open: rollbackProof("post_open"),
    load: proof("load"), counts: proof("counts"), approvals: proof("approvals"),
    final_manifest: { ...scope, integrity_sha256: scope.manifest_sha256 }, window: { ...scope, window_ms: 1000 },
    operational_evidence: { technical_rehearsal: technical, acceptance_rehearsal: acceptance, measured_restore: restore },
  };
  const pkg = sealCutoverPackage(input);
  return { input, pkg, pin: { identity: scope, integrity_sha256: pkg.integrity_sha256 } };
}
const dryRun = (pkg: unknown, pin: unknown, change: { status?: string; externalEffects?: number; stage?: string; identity?: object } = {}) => {
  const time = clock("2026-12-30T12:00:00.000Z");
  let ran = false;
  const result = recordFinalDryRun({ pkg, pin, request: { stage: change.stage ?? "opening", identity: { ...identity, ...change.identity } } }, {
    clock: time,
    async dryRun() {
      ran = true;
      time.advance(700);
      return { report: { status: change.status ?? "ready" } as never, externalEffects: change.externalEffects ?? 0 };
    },
  });
  return Object.assign(result, { ran: () => ran });
};

test("os quatro recibos medidos pelo comando deixam o selo pronto, e sem o último ele segue bloqueado", async () => {
  const { input, pkg, pin } = await pendingPackage();
  assert.deepEqual(pkg.missing_evidence, ["final_dry_run"]);
  const { receipt } = await dryRun(pkg, pin);
  const ready = sealCutoverPackage({ ...input, operational_evidence: { ...input.operational_evidence, final_dry_run: receipt } });
  assert.deepEqual(verifyCutoverPackage(ready), { status: "ready" });
  assert.equal(receipt.content_sha256, pkg.content_sha256);
  assert.equal(input.acceptance_rehearsal.restore_seconds, 61);
  assert.equal(input.acceptance_rehearsal.post_open_seconds, 2.5);
  assert.equal(input.restore.finished_at, "2026-12-28T10:00:05.000Z");
});

test("medida digitada, campo a mais, comando vazio e referência só de algarismos são recusados antes de executar", async () => {
  const refused = { reason: "evidence_request_invalid" };
  for (const request of [
    { ...plan("e1"), restore_seconds: 1 },
    { ...plan("e1"), scope: { ...scope, backup_bytes: 1 } },
    { ...plan("e1"), scope: { ...scope, organization_ref: "12345678901" } },
    { ...plan("e1"), execution_ref: "12345678901" },
    { ...plan("e1"), probe: [] },
    { ...plan("e1"), phases: { ...plan("e1").phases, restore: 61 } },
    { ...plan("e1"), phases: { ...plan("e1").phases, restore: undefined, extra: ["x"] } },
  ]) {
    const attempt = rehearsal("technical", "e1", "2026-12-28T12:00:00.000Z", undefined, {}, request);
    await assert.rejects(attempt, refused);
    assert.deepEqual(attempt.steps, []);
  }
  await assert.rejects(recordMeasuredRestore({ ...restoreRequest, backup_bytes: 9 }, restorePorts()), refused);
  await assert.rejects(recordMeasuredRestore({ ...restoreRequest, backup_path: "" }, restorePorts()), refused);
});

test("fase que falha ou responde por outra execução não vira recibo", async () => {
  const start = "2026-12-28T12:00:00.000Z";
  await assert.rejects(rehearsal("technical", "e1", start, undefined, { status: "failed" }), { reason: "evidence_rehearsal_source_frozen_failed" });
  await assert.rejects(rehearsal("technical", "e1", start, undefined, { execution_ref: "outra" }), { reason: "evidence_rehearsal_source_frozen_failed" });
  await assert.rejects(recordRehearsal("technical", plan("e1"), undefined, {
    clock: clock(start), run: async (_command, { step, ...context }) => step === "probe" ? probe : { ...context, phase: step, status: "passed" },
  }), { reason: "evidence_measurement_invalid" }, "sem tempo medido não há recibo");
});

test("o aceite exige o recibo técnico íntegro, outra execução e início posterior", async () => {
  const technical = await rehearsal("technical", "ensaio-1", "2026-12-28T12:00:00.000Z");
  const late = "2026-12-29T12:00:00.000Z";
  for (const wrong of [undefined, { ...technical, restore_seconds: 1 }, sealReceipt({ ...technical, integrity_sha256: undefined, kind: "acceptance" })]) {
    await assert.rejects(rehearsal("acceptance", "ensaio-2", late, wrong), { reason: "evidence_technical_rehearsal_invalid" });
  }
  const order = { reason: "evidence_acceptance_not_after_technical" };
  await assert.rejects(rehearsal("acceptance", "ensaio-1", late, technical), order);
  await assert.rejects(rehearsal("acceptance", "ensaio-2", "2026-12-28T12:00:30.000Z", technical), order);
});

test("restore recusa banco ocupado, cópia trocada e contagem diferente", async () => {
  const run = (change: object) => recordMeasuredRestore(restoreRequest, restorePorts(change));
  await assert.rejects(run({ countRestoreTables: async () => 1 }), { reason: "evidence_restore_target_not_empty" });
  await assert.rejects(run({ restore: async () => "2".repeat(64) }), { reason: "evidence_backup_changed" });
  await assert.rejects(run({ countRestored: async () => ({ ...counts, users: 4 }) }), { reason: "evidence_restore_counts_differ" });
  await assert.rejects(run({ countSource: async () => ({ ...counts, users: 0 }), countRestored: async () => ({ ...counts, users: 0 }) }),
    { reason: "evidence_measurement_invalid" });
});

test("o ensaio seco só vira recibo sobre o pacote aprovado, pronto e sem efeito", async () => {
  const { input, pkg, pin } = await pendingPackage();
  const notPending = { reason: "evidence_package_not_pending_dry_run" };
  for (const [wrongPkg, wrongPin] of [
    [{ ...pkg, window_ms: 2 }, pin],
    [pkg, { ...pin, integrity_sha256: "9".repeat(64) }],
    [pkg, null],
  ]) {
    const attempt = dryRun(wrongPkg, wrongPin);
    await assert.rejects(attempt, notPending);
    assert.equal(attempt.ran(), false);
  }
  const noRestore = sealCutoverPackage({ ...input, operational_evidence: { ...input.operational_evidence, measured_restore: undefined } });
  await assert.rejects(dryRun(noRestore, { ...pin, integrity_sha256: noRestore.integrity_sha256 }), notPending);
  const noLoad = sealCutoverPackage({ ...input, load: undefined });
  await assert.rejects(dryRun(noLoad, { ...pin, integrity_sha256: noLoad.integrity_sha256 }), notPending);
  await assert.rejects(dryRun(pkg, pin, { stage: "T0" }), { reason: "evidence_request_invalid" });
  await assert.rejects(dryRun(pkg, pin, { identity: { batch_ref: "outro" } }), { reason: "evidence_request_invalid" });
  await assert.rejects(dryRun(pkg, pin, { status: "blocked" }), { reason: "evidence_dry_run_blocked" });
  await assert.rejects(dryRun(pkg, pin, { externalEffects: 1 }), { reason: "evidence_external_effect_detected" });
});

test("o recibo só sai em arquivo novo fora de repositório", async () => {
  await assert.rejects(resolveReceiptDestination(join(repository, "tests", "recibo.json")), { reason: "evidence_destination_inside_repository" });
  await mkdir(join(folder, "outro", ".git"), { recursive: true });
  await assert.rejects(resolveReceiptDestination(join(folder, "outro", "recibo.json")), { reason: "evidence_destination_inside_repository" });
  await assert.rejects(resolveReceiptDestination(join(folder, "nao-existe", "recibo.json")), { reason: "evidence_destination_invalid" });
  const destination = await resolveReceiptDestination(join(folder, "recibo.json"));
  await writeReceipt(destination, { a: 1 });
  await assert.rejects(resolveReceiptDestination(join(folder, "recibo.json")), { reason: "evidence_destination_exists" });
  await assert.rejects(writeReceipt(destination, { a: 2 }), { reason: "evidence_destination_exists" });
  assert.deepEqual(JSON.parse(await readFile(destination, "utf8")), { a: 1 });
});

test("só banco local, e só o descartável recebe a restauração", () => {
  const local = "postgresql://u:s@127.0.0.1:5432/";
  assert.ok(readLocalDatabase(`${local}erp`, "source"));
  assert.ok(readLocalDatabase(`${local}erp_restore_drill`, "restore"));
  const refused = { reason: "evidence_database_not_disposable" };
  for (const [url, use] of [
    ["postgresql://u:s@banco.exemplo:5432/erp", "source"], ["postgresql://u:s@banco.exemplo/erp_restore_drill", "restore"],
    [`${local}erp`, "restore"], [`${local}erp_restore_drill`, "source"], [`${local}erp?host=banco.exemplo`, "source"], ["mysql://127.0.0.1/erp", "source"],
  ] as const) assert.throws(() => readLocalDatabase(url, use), refused, url);
  assert.throws(() => readLocalDatabase(undefined, "source"), { reason: "evidence_database_invalid" });
});

test("bytes e hash saem do arquivo entregue ao restaurador, que precisa terminar com sucesso", async () => {
  const path = join(folder, "copia.dump");
  const content = Buffer.alloc(200_000, 7);
  await writeFile(path, content);
  const sha256 = createHash("sha256").update(content).digest("hex");
  assert.deepEqual(await measureFile(path), { bytes: content.length, sha256 });
  const child = (code: string) => feedFile(path, [process.execPath, "-e", code], process.env);
  assert.equal(await child("process.stdin.resume()"), sha256);
  await assert.rejects(child("process.stdin.resume();process.stdin.on('end',()=>process.exit(3))"), { reason: "evidence_restore_failed" });
});

test("chamada de rede durante o ensaio seco é contada", async () => {
  const server = createServer((_request, response) => response.end("ok"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  try {
    const measured = await countOutboundCalls(async () => (await fetch(`http://127.0.0.1:${port}`)).text());
    assert.deepEqual(measured, { value: "ok", calls: 1 });
    assert.equal((await countOutboundCalls(async () => 1)).calls, 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("o comando mede um ensaio de verdade em processos e a saída não traz caminho nem comando", async () => {
  const cli = join(repository, "scripts", "legacy-import", "cutover.ts");
  const step = join(folder, "passo.cjs");
  await writeFile(step, `const {step,...c}=JSON.parse(process.env.ERP_REHEARSAL_CONTEXT);
setTimeout(()=>console.log(JSON.stringify(step==="probe"?${JSON.stringify(probe)}:{...c,phase:step,status:"passed"})),5);`);
  const command = [process.execPath, step];
  const request = join(folder, "pedido.json");
  await writeFile(request, JSON.stringify({
    ...plan("ensaio-1"), probe: command, phases: Object.fromEntries(dryRehearsalPhases.map((phase) => [phase, command])),
  }));
  const run = (args: string[], env: object = {}) => spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: repository, encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", ...env },
  });
  const destination = join(folder, "tecnico.json");
  const args = ["--record-evidence", "technical_rehearsal", request, destination];
  const remote = run(args, { DATABASE_URL: "postgresql://u:s@banco.exemplo/erp" });
  assert.deepEqual([remote.status, remote.stdout, remote.stderr.trim()], [1, "", "evidence_database_not_disposable"]);
  await assert.rejects(recordEvidence(args.slice(1), { NODE_ENV: "production" }), { reason: "evidence_production_forbidden" });
  await assert.rejects(recordEvidence(["final_dry_run", request, destination], {}), { reason: "evidence_usage" });
  const result = run(args);
  assert.equal(result.stderr, "");
  const text = await readFile(destination, "utf8");
  const receipt = JSON.parse(text);
  assert.deepEqual(JSON.parse(result.stdout), { status: "recorded", evidence: "technical_rehearsal", integrity_sha256: receipt.integrity_sha256 });
  assert.ok(receipt.restore_seconds > 0 && receipt.post_open_seconds > 0);
  assert.ok(!text.includes("passo.cjs") && !text.includes(dirname(step)));
});

test("--dry-run ligado ao recibo mede a gravação do banco e só grava com o relatório pronto", async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { runRecordedDryRun } = await import("../scripts/legacy-import/cutover.js");
  const { pkg, pin } = await pendingPackage();
  const run = (writes: number) => runRecordedDryRun({
    async $transaction(work: (tx: unknown) => unknown) {
      return work({
        async $executeRaw() { return 1; },
        async $queryRaw(query: TemplateStringsArray) {
          return query.join("").includes("pg_stat_xact_all_tables") ? [{ writes }] : [];
        },
      });
    },
  } as never, { tenantId: "00000000-0000-4000-8000-000000000001", stage: "opening", identity, expectedPhase: "BEFORE_OPEN" }, pkg, pin);
  await assert.rejects(run(3), { reason: "evidence_external_effect_detected" });
  await assert.rejects(run(0), { reason: "evidence_dry_run_blocked" }, "sem as origens dos portões o ensaio seco não passa");
});
