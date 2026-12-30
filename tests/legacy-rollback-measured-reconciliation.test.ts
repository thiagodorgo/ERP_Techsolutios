import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { getLegacyReconciliationDimensions, reconciliationDimensionResult, remeasuredVersion } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LEGACY_RECONCILIATION_M06_VERSION, type LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { withPrismaReconciliation } from "../src/modules/legacy-import/rollback-fact-sources.js";
import type { ResolveAfterOpenRollbackSources } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { planAfterOpenCapture, type AfterOpenFact } from "../src/modules/legacy-import/rollback.service.js";

const batchId = randomUUID();
const scope = { tenantId: randomUUID(), importBatchId: batchId, rollbackId: "volta_1" };
const t0 = "2027-01-01T03:00:00.000Z";
const empty = { batchId, money: [], fiscal: [], media: [], parity: [] };
const slice = (sourceTable: string, preserved: string[], held: string[] = []) =>
  ({ sourceTable, sourceKeys: [...preserved, ...held], preservedKeys: preserved, heldKeys: held, structureOnlyKeys: [] });
const loadReport: LegacyReconciliationSnapshot = { ...empty, tables: [slice("veiculos_apresentar", ["1", "2"], ["3"])] };
const auctionReport: LegacyReconciliationSnapshot = {
  ...empty, reportVersion: LEGACY_RECONCILIATION_M06_VERSION,
  tables: [
    slice("m06:leilao_veiculos:acervo", ["0"]), slice("m06:leilao_veiculos:espera", [], ["0", "1"]),
    slice("m06:veiculos_itens:acervo", ["0", "1"]), slice("m06:veiculos_itens:espera", [], ["0"]),
  ],
};
function rowsFor(snapshot: LegacyReconciliationSnapshot, measurement = 0) {
  const report = reconcileLegacySnapshot(snapshot);
  return getLegacyReconciliationDimensions(report.version)!.map((dimension) => ({
    report_version: measurement ? remeasuredVersion(report.version, measurement) : report.version, dimension, status: report.status,
    result: reconciliationDimensionResult(report, dimension), integrity_sha256: report.integritySha256, updated_at: new Date(),
  }));
}
const record = (source_table: string, source_key: string, payload: object = {}) => ({ source_system: "antigo", source_table, source_key, payload });
const hold = (source_table: string, source_key_ref: string) => ({ source_table, source_key_ref });
const payment = (id: string, cents: number): AfterOpenFact =>
  ({ kind: "payment", sourceRef: id, occurredAt: t0, confirmed: true, cents, decision: "KEEP_ERP_CONFIRMED" });
const sent = { id: "envio", confirmed_at: new Date(t0) };

type World = { reports: object[]; records: ReturnType<typeof record>[]; issues: ReturnType<typeof hold>[]; facts: AfterOpenFact[]; sent: object[] };
/** O que a carga deixou no banco: a linha 3 e as do leilão em espera têm registro ou só pendência, como no importador. */
const world = (): World => ({
  reports: [...rowsFor(loadReport), ...rowsFor(auctionReport)],
  records: [
    record("veiculos_apresentar", "1"), record("veiculos_apresentar", "2"), record("veiculos_apresentar", "3"),
    record("leilao_veiculos", "10", { veiculos_itens: [{ vei_id: "a" }, { vei_id: "b" }] }),
    // O mesmo veículo em outro leilão traz os mesmos itens.
    record("leilao_veiculos", "11", { veiculos_itens: [{ vei_id: "a" }, { vei_id: "b" }] }),
  ],
  issues: [
    hold("veiculos_apresentar", "3"),
    hold("leilao_veiculos", legacyIssueKeyRef("antigo", "leilao_veiculos", "11")),
    hold("leilao_veiculos", legacyIssueKeyRef("antigo", "leilao_veiculos", "12")),
    hold("leilao_veiculos", legacyIssueKeyRef("antigo", "leilao_veiculos", "12")),
    hold("veiculos_itens", legacyIssueKeyRef("antigo", "veiculos_itens", "z")),
  ],
  facts: [payment("p1", 700)], sent: [sent],
});
const capture = planAfterOpenCapture(scope, t0, [payment("p1", 700), {
  kind: "dispatch", sourceRef: "envio", confirmedAt: t0, confirmed: true, cents: 0, decision: "KEEP_ERP_CONFIRMED",
}]);

function sources(state: World, external?: object) {
  const inBatch = <T extends { source_table: string }>(rows: T[]) => async ({ where }: { where: Record<string, unknown> }) => {
    assert.equal(where.tenant_id, scope.tenantId);
    assert.equal(where.import_batch_id, batchId);
    return rows.filter((row) => row.source_table === where.source_table);
  };
  const tx = {
    async $queryRaw() { return [{ t0 }]; },
    legacyReconciliationResult: { async findMany() { return state.reports; } },
    historicalRecord: { findMany: inBatch(state.records) },
    legacyImportIssue: { findMany: inBatch(state.issues) },
    impoundOutboxEvent: { async findMany() { return state.sent; } },
  };
  const base = { async readFacts() { return state.facts; }, async readReconciliation() { return external; } };
  return withPrismaReconciliation((() => base) as unknown as ResolveAfterOpenRollbackSources)(tx as never, scope, "pessoa");
}
const measure = async (state: World) => {
  const snapshot = await sources(state).measureReconciliation!(capture);
  return snapshot && reconcileLegacySnapshot(snapshot);
};

test("mede cada tabela da carga e cada fato da captura contra o banco, e fecha", async () => {
  const report = await measure(world());
  assert.deepEqual(report?.blockers, []);
  assert.equal(report?.status, "ready");
  assert.deepEqual(report?.counts.tables.map(({ sourceTable, sourceCount, heldCount }) => [sourceTable, sourceCount, heldCount]), [
    ["leilao_veiculos", 3, 1], ["rollback_facts", 2, 0], ["veiculos_apresentar", 3, 0], ["veiculos_itens", 3, 1],
  ]);
  assert.deepEqual(report?.parity.map(({ sourceCents, targetCents }) => [sourceCents, targetCents]), [["700", "700"]]);
});

test("linha perdida, linha a mais, fato sumido, fato novo ou valor mudado aparecem como diferença", async () => {
  const cases: [string, string, (state: World) => void][] = [
    ["linha perdida", "counts.veiculos_apresentar", (state) => { state.records.splice(0, 1); }],
    ["linha a mais", "counts.veiculos_apresentar", (state) => { state.records.push(record("veiculos_apresentar", "9")); }],
    ["linha em espera perdida", "counts.leilao_veiculos", (state) => { state.issues.splice(2, 2); }],
    ["item do veículo perdido", "counts.veiculos_itens", (state) => {
      for (const row of state.records.slice(3)) row.payload = { veiculos_itens: [{ vei_id: "a" }] };
    }],
    ["fato sumido", "counts.rollback_facts", (state) => { state.facts = []; }],
    ["fato novo", "counts.rollback_facts", (state) => { state.facts.push(payment("p2", 0)); }],
    ["envio sumido", "counts.rollback_facts", (state) => { state.sent = []; }],
    ["valor mudado", "parity.rollback_total", (state) => { state.facts = [payment("p1", 701)]; }],
  ];
  for (const [name, dimension, change] of cases) {
    const state = world();
    change(state);
    const report = await measure(state);
    assert.equal(report?.status, "blocked", name);
    assert.ok(report?.blockers.some((blocker) => blocker.dimension === dimension), `${name}: ${JSON.stringify(report?.blockers)}`);
  }
});

test("sem o relatório íntegro da carga, ou com dimensão que não se relê, não há medição", async () => {
  const zero = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const load = rowsFor(loadReport);
  const cases: [string, object[]][] = [
    ["sem relatório", []],
    ["só uma remedição anterior", rowsFor(loadReport, 1)],
    ["dimensão ausente", load.slice(1)],
    ["contagem adulterada", load.map((row) => row.dimension === "counts"
      ? { ...row, result: { data: { tables: [{ sourceTable: "veiculos_apresentar", sourceCount: 0 }] }, blockers: [] } } : row)],
    ["carga com diferença", rowsFor({ ...empty, tables: [{ ...slice("veiculos_apresentar", ["1"]), preservedKeys: [] }] })],
    ["dinheiro", rowsFor({ ...loadReport, money: [{ settlementKey: "s", recordClass: "production",
      group: { process: "p", account: "a", month: "2026-12", beneficiary: "b" }, source: zero, target: zero }] })],
    ["fiscal", rowsFor({ ...loadReport, fiscal: [{ documentKey: "n", type: "nfe", series: "1", status: "issued", sourceCount: 1, targetCount: 1 }] })],
    ["mídia", rowsFor({ ...loadReport, media: [{ referenceKey: "m", objectPresent: true, requiredForCutover: true }] })],
    ["paridade", rowsFor({ ...loadReport, parity: [{ reportCode: "r", sourceCents: "1", targetCents: "1" }] })],
    ["geografia", rowsFor({ ...loadReport, geography: [] })],
  ];
  for (const [name, reports] of cases) assert.equal(await measure({ ...world(), reports }), undefined, name);
});

test("a conferência relê a última medição com os mesmos fatos da captura, e a trazida de fora prevalece", async () => {
  const snapshot = await sources(world()).measureReconciliation!(capture);
  const state = world();
  state.reports.push(...rowsFor(snapshot!, 1));
  const found = await sources(state).readReconciliation(capture);
  assert.equal(found?.reportRef, reconcileLegacySnapshot(snapshot!).integritySha256);
  assert.deepEqual(found?.reactivation.after, found?.reactivation.before);
  const external = { reportRef: "de_fora" };
  assert.equal(await sources(state, external).readReconciliation(capture), external);
  state.facts.push(payment("p2", 5));
  const changed = await sources(state).readReconciliation(capture);
  assert.notDeepEqual(changed?.reactivation.after, changed?.reactivation.before);
});
