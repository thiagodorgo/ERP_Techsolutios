import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getLegacyReconciliationDimensions, reconciliationDimensionResult, readMeasuredVersion, remeasuredVersion } from "../src/modules/legacy-import/reconciliation.repository.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { resolvePrismaAfterOpenFacts } from "../src/modules/legacy-import/rollback-fact-sources.js";
import { measureAfterOpenReconciliation, planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";
import { ROLLBACK_PRE_T0, ROLLBACK_T0 } from "./helpers/rollback-after-open-seed.js";
import { createRollbackDrillMemory } from "./helpers/rollback-drill-memory.js";
import { runAfterOpenDrill, runBeforeOpenDrill } from "./helpers/rollback-drill.js";

// O mesmo percurso que a suíte `-db` roda no PostgreSQL. Aqui ele prova, sem banco, que o ensaio
// chega ao fim pelos serviços do produto: cadeia do ledger, ordem dos atos e releitura.
function drill(reconciledAt?: Date) {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const at = new Date(ROLLBACK_T0);
  const facts = {
    custody: [
      { id: randomUUID(), tenant_id: tenantId, occurred_at: at },
      { id: randomUUID(), tenant_id: tenantId, occurred_at: new Date(ROLLBACK_PRE_T0) },
    ],
    payments: [{ id: randomUUID(), tenant_id: tenantId, provider_paid_at: at, gross_cents: 10_000n }],
    fiscal: [{ id: randomUUID(), tenant_id: tenantId, confirmed_at: at, total_amount: "200.00" }],
    dispatches: [],
  };
  const target = { tenantId, batchId, people: { platform: randomUUID(), group: randomUUID(), finance: randomUUID() } };
  return { db: createRollbackDrillMemory(tenantId, batchId, facts, reconciledAt), target, readPreserved: async () => structuredClone(facts) };
}

test("ensaio antes da abertura chega à conclusão e relê o estado preservado com o ERP fechado", async () => {
  const { db, target, readPreserved } = drill();
  const result = await runBeforeOpenDrill(db, target, readPreserved);
  assert.deepEqual(result.after, result.before);
  assert.ok(result.recoveryMs > 0);
});

test("ensaio depois da abertura chega à conclusão e relê os mesmos fatos com o ERP fechado", async () => {
  const { db, target, readPreserved } = drill();
  const result = await runAfterOpenDrill(db, target, readPreserved);
  assert.equal(result.capture.factRefs.length, 3, "o fato anterior a T0 fica fora");
  assert.equal(result.capture.totalCents, 30_000);
  assert.equal(result.reread.captureDigest, result.capture.captureDigest);
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.ledger.map(({ previous_hash }) => previous_hash),
    [null, ...result.ledger.slice(0, -1).map(({ integrity_sha256 }) => integrity_sha256)]);
  assert.ok(result.recoveryMs > 0);
});

test("conciliação medida antes do último destino não conclui a volta", async () => {
  const { db, target, readPreserved } = drill(new Date(0));
  await assert.rejects(runAfterOpenDrill(db, target, readPreserved), { reason: "legacy_rollback_reconciliation_pending" });
});

const batchId = randomUUID();
const tenantId = randomUUID();
const scope = { tenantId, importBatchId: batchId, rollbackId: "volta_1" };
const report = (key: string, blocked = false) => reconcileLegacySnapshot({
  batchId, money: [], fiscal: [], media: [], parity: [],
  tables: [{ sourceTable: "synthetic", sourceKeys: [key], preservedKeys: blocked ? [] : [key], heldKeys: [], structureOnlyKeys: [] }],
});
const rowsFor = (value: ReturnType<typeof report>, measurement: number, at: string) =>
  getLegacyReconciliationDimensions(value.version)!.map((dimension) => ({
    report_version: measurement ? remeasuredVersion(value.version, measurement) : value.version, dimension, status: value.status,
    result: reconciliationDimensionResult(value, dimension), integrity_sha256: value.integritySha256,
    created_at: new Date(at), updated_at: new Date(at), tenant_id: tenantId, import_batch_id: batchId,
  }));

test("a volta lê só a última medição: uma anterior pronta não encobre a última com diferença", async () => {
  const none = { async findMany() { return []; } };
  const read = (rows: unknown[]) => resolvePrismaAfterOpenFacts({
    legacyReconciliationResult: { async findMany() { return rows; } },
    async $queryRaw() { return [{ t0: ROLLBACK_T0 }]; },
    custodyEvent: none, impoundPaymentReceipt: none, fiscalDocument: none, impoundOutboxEvent: none,
  } as never, scope, "actor").readReconciliation(planAfterOpenCapture(scope, ROLLBACK_T0, []));
  const load = rowsFor(report("carga"), 0, "2026-01-01T00:00:00Z");
  const second = rowsFor(report("b"), 2, "2026-01-03T00:00:00Z");
  const tenth = rowsFor(report("c"), 10, "2026-01-10T00:00:00Z");
  const latest = await read([...load, ...tenth, ...second]);
  assert.equal(latest?.reportRef, report("c").integritySha256);
  assert.equal(latest?.report.version, "legacy_reconciliation@1");
  assert.equal(latest?.measuredAt.toISOString(), "2026-01-10T00:00:00.000Z");
  assert.equal(await read([...load, ...second, ...rowsFor(report("d", true), 3, "2026-01-04T00:00:00Z")]), undefined);
});

test("o relatório da carga ignora a remedição e não vira erro de versão", async () => {
  const load = rowsFor(report("carga"), 0, "2026-01-01T00:00:00Z");
  const service = new LegacyReconciliationService(
    { async save() {}, async list() { return [...load, ...rowsFor(report("b"), 1, "2026-01-02T00:00:00Z")] as never; } },
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  );
  const actor = { tenantId, userId: randomUUID(), permissions: ["legacy_import:read", "legacy_import:read_reconciliation"], roles: ["tenant_admin"] };
  const found = await service.get(actor as never, batchId) as { integritySha256: string; reports?: unknown };
  assert.equal(found.integritySha256, report("carga").integritySha256);
  assert.equal(found.reports, undefined);
});

test("o fechamento da carga não aceita a remedição no lugar da conciliação bloqueada da carga", async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { PrismaLegacyCloseoutRepository } = await import("../src/modules/legacy-import/closeout-prisma.repository.js");
  const batch = { state: "done", rows_read: 0, rows_written: 0, rows_held: 0, rows_skipped_structure_only: 0 };
  const close = (rows: unknown[]) => new PrismaLegacyCloseoutRepository({
    async $transaction(work: (tx: unknown) => unknown) {
      return work({
        async $executeRaw() { return 1; }, async $queryRaw() { return []; },
        legacyImportBatch: { async findFirst() { return batch; } },
        legacyImportIssue: { async count() { return 0; }, async findMany() { return []; } },
        legacyReconciliationResult: { async findMany() { return rows; } },
      });
    },
  } as never).closeAtomically(tenantId, randomUUID(), { batchId } as never);
  const ready = rowsFor(report("b"), 1, "2026-01-02T00:00:00Z");
  await assert.rejects(close([...rowsFor(report("carga", true), 0, "2026-01-01T00:00:00Z"), ...ready]), { reason: "reconciliation_not_ready" });
});

test("remedição recusa lote, fase, modo, alçada e fonte de medição errados", async () => {
  const capture = planAfterOpenCapture(scope, ROLLBACK_T0, []);
  const event = (eventType: string, metadata: object = {}) => ({ ...scope, eventType, metadata, sourceOccurredAt: new Date() });
  const events = [
    event("REQUESTED"), event("PLATFORM_APPROVED"), event("GROUP_APPROVED"), event("WRITES_FROZEN"),
    event("EVENTS_CAPTURED", {
      eventCount: 0, totalCents: 0, financeRequired: 0, captureDigest: capture.captureDigest, captureRef: capture.captureRef,
    }),
  ];
  const good = {
    state: { mode: "FROZEN_FOR_ROLLBACK", phase: "AFTER_OPEN", batchId, t0: ROLLBACK_T0 }, events,
    async revalidateApprovals() { return true; },
    async measureReconciliation() { return { batchId, tables: [], money: [], fiscal: [], media: [], parity: [] }; },
  };
  const run = (change: object) => measureAfterOpenReconciliation({ ...good, ...change } as never, scope);
  assert.equal((await run({})).batchId, batchId);
  await assert.rejects(run({ state: { ...good.state, batchId: randomUUID() } }), { reason: "legacy_rollback_batch_conflict" });
  await assert.rejects(run({ state: { ...good.state, mode: "OPEN" } }), { reason: "cutover_not_frozen" });
  await assert.rejects(run({ state: { ...good.state, phase: "BEFORE_OPEN" } }), { reason: "cutover_not_frozen" });
  await assert.rejects(run({ events: events.slice(0, 4) }), { reason: "legacy_rollback_invalid_transition" });
  await assert.rejects(run({ async revalidateApprovals() { return false; } }), { reason: "legacy_rollback_not_approved" });
  await assert.rejects(run({ measureReconciliation: undefined }), { reason: "legacy_rollback_reconciliation_pending" });
  await assert.rejects(run({ async measureReconciliation() { return { ...await good.measureReconciliation(), batchId: "outro" }; } }),
    { reason: "legacy_rollback_batch_conflict" });
});

test("número da medição vai e volta, e fora da faixa é recusado", () => {
  assert.deepEqual(readMeasuredVersion(remeasuredVersion("legacy_reconciliation@1", 12)), { version: "legacy_reconciliation@1", measurement: 12 });
  assert.deepEqual(readMeasuredVersion("legacy_reconciliation@1"), { version: "legacy_reconciliation@1", measurement: 0 });
  for (const wrong of [0, -1, 1.5, 1_000_000]) assert.throws(() => remeasuredVersion("legacy_reconciliation@1", wrong));
});
