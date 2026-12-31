import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { m04PrivateSourceTable } from "../src/modules/legacy-import/importers/m04.import.js";
import { toLegacyM10ReconciliationSnapshot, transformLegacyM10PaymentsFiscal } from "../src/modules/legacy-import/importers/m10.import.js";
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

test("dimensão sem linha no acervo do lote diz qual é, e nunca vira medição", async () => {
  const amounts = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const settled = (recordClass: string) => ({ settlementKey: "s", recordClass,
    group: { process: "p", account: "a", month: "2026-12", beneficiary: "b" }, source: amounts, target: amounts });
  const cases: [string, Partial<LegacyReconciliationSnapshot>][] = [
    ["money.settlements", { money: [settled("historical")] }],
    ["money.test_rows", { money: [settled("test")] }],
    ["fiscal", { fiscal: [{ documentKey: "n", type: "nfe", series: "1", status: "issued", sourceCount: 1, targetCount: 1 }] }],
  ];
  for (const [dimension, change] of cases) {
    const told: string[] = [];
    const state = { ...world(), reports: rowsFor({ ...loadReport, ...change }) };
    assert.equal(await sources(state).measureReconciliation!(capture, (name) => { told.push(name); }), undefined);
    assert.deepEqual(told, [dimension]);
  }
});

test("nota antiga e extrato antigo são relidos no acervo: situação ou centavo mudado aparece", async () => {
  const old: LegacyReconciliationSnapshot = {
    ...empty, tables: [slice("documentos_fiscais", ["7"]), slice("conta_corrente", ["1", "2"])],
    fiscal: [{ documentKey: "n", type: "NFS-e", series: "SEM_SERIE", status: "NAO_MAPEADA", sourceCount: 1, targetCount: 1 }],
    parity: [
      { reportCode: "conta_corrente.cc_saldo", sourceCents: "700", targetCents: "700" },
      { reportCode: "conta_corrente.cc_saldo.2", sourceCents: "-300", targetCents: "-300" },
    ],
  };
  const state = (): World => ({ ...world(), reports: rowsFor(old), issues: [], records: [
    record("documentos_fiscais", "7", { df_tipo: "NFS-e", df_status: "situacao sem mapa" }),
    record("conta_corrente", "1", { cc_saldo: "1000" }), record("conta_corrente", "2", { cc_saldo: "-300" }),
  ] });
  assert.deepEqual((await measure(state()))?.blockers, []);
  const cases: [string, string, (state: World) => void][] = [
    ["tipo da nota", "counts.legacy_fiscal", ({ records }) => { records[0]!.payload = { df_tipo: "CT-e", df_status: "x" }; }],
    ["centavo da célula", "parity.conta_corrente.cc_saldo.2", ({ records }) => { records[2]!.payload = { cc_saldo: "-299" }; }],
    ["centavo da coluna", "parity.conta_corrente.cc_saldo", ({ records }) => { records[1]!.payload = { cc_saldo: "999" }; }],
    ["célula ausente", "counts.legacy_parity", ({ records }) => { records[2]!.source_key = "3"; }],
  ];
  for (const [name, dimension, change] of cases) {
    const changed = state();
    change(changed);
    const report = await measure(changed);
    assert.ok(report?.blockers.some((blocker) => blocker.dimension === dimension), `${name}: ${JSON.stringify(report?.blockers)}`);
  }
});

test("as contas do legado são relidas em reais no acervo privado do M04, com o custo subtraindo", async () => {
  const contas = m04PrivateSourceTable("contas");
  const code = "m13_07.result.2026-11.org.gross_result";
  const cell = (sourceKey: string, negative?: true) => ({ sourceTable: contas, sourceColumn: "ct_valor", sourceKey, ...(negative && { negative }) });
  const old: LegacyReconciliationSnapshot = {
    ...empty, tables: [slice(contas, ["m04rev:a", "m04rev:b", "m04rev:c"])],
    parity: [{ reportCode: code, sourceCents: "25050", targetCents: "25050", cells: [cell("m04rev:a"), cell("m04rev:b"), cell("m04rev:c", true)] }],
  };
  const state = (): World => ({ ...world(), reports: rowsFor(old), issues: [], records: [
    record(contas, "m04rev:a", { ct_valor: "100.00" }), record(contas, "m04rev:b", { ct_valor: "250.5" }), record(contas, "m04rev:c", { ct_valor: "100" }),
  ] });
  assert.deepEqual((await measure(state()))?.blockers, []);
  for (const [name, payload] of [["centavo", { ct_valor: "100.01" }], ["valor sumido", { ct_valor: null }]] as const) {
    const changed = state();
    changed.records[2]!.payload = payload;
    assert.ok((await measure(changed))?.blockers.some(({ dimension }) => dimension === `parity.${code}`), name);
  }
  const broken = state();
  broken.records[0]!.payload = { ct_valor: "1.000,00" };
  assert.equal(await measure(broken), undefined, "valor que não se lê nunca vira zero nem medição");
});

test("dinheiro da carga refeito linha a linha: cada conferência acusa sozinha a própria diferença", async () => {
  const pay = (id: string) => ({ pag_id: id, pag_processo: `proc-${id}`, pag_conta: "c", pag_mes: "2026-11", pag_beneficiario: "b",
    pag_calculado: "10.00", pag_cobrado: "10.00", pag_pago: "10.00", pag_liquido: "10.00", pag_estornado: "0.00", pag_saldo: "0.00", pag_data: "2026-11-10" });
  const load = transformLegacyM10PaymentsFiscal({ payments: [pay("1"), pay("2")] });
  const state = () => ({ ...world(), reports: rowsFor(toLegacyM10ReconciliationSnapshot(batchId, load)), issues: [],
    records: load.records.map((row) => ({ ...record(row.sourceTable, row.sourceKey, structuredClone(row.payload) as object), integrity_sha256: row.integritySha256 })) });
  const blockers = async (change: (payloads: Record<string, unknown>[]) => void, reseal: boolean) => {
    const changed = state();
    change(changed.records.map(({ payload }) => payload as Record<string, unknown>));
    if (reseal) for (const row of changed.records) {
      const payload = row.payload as Record<string, unknown>;
      row.integrity_sha256 = createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map((key) => [key, payload[key]])))).digest("hex");
    }
    return (await measure(changed))!.blockers.map(({ dimension }) => dimension);
  };
  assert.deepEqual(await blockers(() => {}, false), []);
  assert.deepEqual(await blockers(() => {}, true), [], "o selo refeito aqui é o mesmo que a carga grava");
  // Mesmo com o selo refeito, o total de cada campo e a lista de grupos continuam lidos do acervo.
  assert.deepEqual(await blockers(([first]) => { first!.pag_cobrado = "9.99"; }, true), ["parity.legacy_money.charged"]);
  assert.deepEqual(await blockers(([first]) => { first!.pag_conta = "outra"; }, true), ["counts.legacy_money_groups"]);
  // Um centavo trocado entre dois grupos não muda total nem grupo: quem acusa é o selo de cada linha.
  assert.deepEqual(await blockers(([first, second]) => { first!.pag_pago = "10.01"; second!.pag_pago = "9.99"; }, false), ["counts.legacy_money_rows"]);
});
