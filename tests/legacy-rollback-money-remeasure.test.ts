// gvoltadin-2812 — remedição da volta com dinheiro: títulos, baixas, estornos, saldos e recibos
// do lote certo e da organização certa, por grupo e em centavos, com a régua do corte financeiro
// (um grupo por linha de paridade; a soma total nunca compensa grupos). Diferença de um centavo
// em qualquer grupo impede a volta com o motivo; forma que não se sabe medir fica INDISPONÍVEL.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import { legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import {
  legacyReconciliationIntegrity,
  reconcileLegacySnapshot,
  reconcileM04Money,
} from "../src/modules/legacy-import/reconciliation.engine.js";
import { getLegacyReconciliationDimensions, reconciliationDimensionResult } from "../src/modules/legacy-import/reconciliation.repository.js";
import {
  LEGACY_RECONCILIATION_M04_VERSION,
  type LegacyReconciliationSnapshot,
  type M04ReconciliationMoneyEffect,
} from "../src/modules/legacy-import/reconciliation.types.js";
import { withPrismaReconciliation } from "../src/modules/legacy-import/rollback-fact-sources.js";
import type { ResolveAfterOpenRollbackSources } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { planAfterOpenCapture, type AfterOpenFact } from "../src/modules/legacy-import/rollback.service.js";

const batchId = randomUUID();
const otherBatchId = randomUUID();
const otherTenantId = randomUUID();
const scope = { tenantId: randomUUID(), importBatchId: batchId, rollbackId: "volta_1" };
const t0 = "2027-01-01T03:00:00.000Z";
const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** Carga de contagens mínima (uma tabela, duas linhas preservadas), como no mundo real sem dinheiro. */
const countsOnly: LegacyReconciliationSnapshot = {
  batchId, money: [], fiscal: [], media: [], parity: [],
  tables: [{ sourceTable: "veiculos_apresentar", sourceKeys: ["1", "2"], preservedKeys: ["1", "2"], heldKeys: [], structureOnlyKeys: [] }],
};
function rowsFor(snapshot: LegacyReconciliationSnapshot) {
  const report = reconcileLegacySnapshot(snapshot);
  return getLegacyReconciliationDimensions(report.version)!.map((dimension) => ({
    report_version: report.version, dimension, status: report.status,
    result: reconciliationDimensionResult(report, dimension), integrity_sha256: report.integritySha256, updated_at: new Date(),
  }));
}
const record = (source_table: string, source_key: string, payload: object = {}) =>
  ({ source_system: "antigo", record_class: "historical", source_table, source_key, payload });

/** Efeitos M04 da régua da carga: obrigação (título) e baixa (liquidação), por grupo em centavos. */
const effect = (
  sourceKey: string, eff: "obligation" | "settlement", status: string, month: string, cents: string,
): M04ReconciliationMoneyEffect => ({
  origin: legacyM04RowOrigin("contas", sourceKey, "antigo"), effect: eff, account: "acc-1",
  month, status: status as M04ReconciliationMoneyEffect["status"], currency: "BRL", cents,
});

/** Linhas m04_reconciliation@1 como a carga grava: hash sobre {version,status,census,money}. */
function m04Rows(money: object) {
  const census = { version: "m04_census_parity@1", status: "ready", fields: [], entries: [] };
  const integrity = legacyReconciliationIntegrity({ version: LEGACY_RECONCILIATION_M04_VERSION, status: "ready", census, money });
  return ["money", "parity"].map((dimension) => ({
    report_version: LEGACY_RECONCILIATION_M04_VERSION, dimension, status: "ready",
    result: { data: dimension === "money" ? money : census, blockers: [] },
    integrity_sha256: integrity, updated_at: new Date(),
  }));
}
function baselineOf(effects: readonly M04ReconciliationMoneyEffect[]) {
  const money = reconcileM04Money(effects, effects);
  assert.equal(money.status, "ready", "a linha de base nasce pronta, como na carga");
  return money;
}

const title = (id: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: scope.tenantId, account_id: "acc-1", currency: "BRL", status: "paid", competencia: "2026-11",
  amount: "100.00", paid_amount: "100.00", abatement_amount: "0.00", deleted_at: null, ...over,
});
const entry = (id: string, titleId: string | null, over: Record<string, unknown> = {}) => ({
  id, tenant_id: scope.tenantId, title_id: titleId, account_id: "acc-1", currency: "BRL", competencia: "2026-11",
  amount: "100.00", reversal_of: null, deleted_at: null, ...over,
});
const mapRow = (target_model: string, target_id: string, over: Record<string, unknown> = {}) =>
  ({ tenant_id: scope.tenantId, import_batch_id: batchId, target_model, target_id, ...over });

type World = {
  reports: object[]; records: { source_table: string }[]; issues: { source_table: string }[]; facts: AfterOpenFact[]; sent: object[];
  maps: object[]; titles: object[]; entries: object[]; abatements?: object[];
};
/** Mundo financeiro mínimo: um título pago de 100,00 com a baixa do lote, medido pela carga. */
const paidEffects = [effect("c1", "obligation", "paid", "2026-11", "10000"), effect("c1", "settlement", "paid", "2026-11", "10000")];
const world = (): World => ({
  reports: [...rowsFor(countsOnly), ...m04Rows(baselineOf(paidEffects))],
  records: [record("veiculos_apresentar", "1"), record("veiculos_apresentar", "2")],
  issues: [], facts: [], sent: [],
  maps: [mapRow("FinancialTitle", "t1"), mapRow("FinancialEntry", "e1")],
  titles: [title("t1")],
  entries: [entry("e1", "t1")],
});
const payment = (id: string, cents: number): AfterOpenFact =>
  ({ kind: "payment", sourceRef: id, occurredAt: t0, confirmed: true, cents, decision: "KEEP_ERP_CONFIRMED" });
const emptyCapture = planAfterOpenCapture(scope, t0, []);

function sources(state: World) {
  const inBatch = <T extends { source_table: string }>(rows: T[]) => async ({ where }: { where: Record<string, any> }) => {
    assert.equal(where.tenant_id, scope.tenantId);
    assert.equal(where.import_batch_id, batchId);
    return rows.filter((row) => row.source_table === where.source_table);
  };
  const scoped = (where: Record<string, any>) => {
    assert.equal(where.tenant_id, scope.tenantId, "toda leitura financeira filtra a organização");
    assert.equal(where.deleted_at, null);
  };
  const tx = {
    async $queryRaw() { return [{ t0 }]; },
    legacyReconciliationResult: { async findMany() { return state.reports; } },
    historicalRecord: { findMany: inBatch(state.records) },
    legacyImportIssue: { findMany: inBatch(state.issues) },
    impoundOutboxEvent: { async findMany() { return state.sent; } },
    legacyRecordMap: { async findMany({ where }: { where: Record<string, any> }) {
      // O vínculo do dinheiro é o mapa do lote: organização E lote certos, exigidos na consulta.
      assert.equal(where.tenant_id, scope.tenantId);
      assert.equal(where.import_batch_id, batchId);
      const models: string[] = where.target_model.in;
      return (state.maps as any[]).filter((map) =>
        map.tenant_id === where.tenant_id && map.import_batch_id === where.import_batch_id &&
        models.includes(map.target_model));
    } },
    financialTitle: { async findMany({ where }: { where: Record<string, any> }) {
      scoped(where);
      const ids: string[] = where.id.in;
      return (state.titles as any[]).filter((row) =>
        row.tenant_id === where.tenant_id && !row.deleted_at && ids.includes(row.id));
    } },
    financialEntry: { async findMany({ where }: { where: Record<string, any> }) {
      scoped(where);
      const rows = (state.entries as any[]).filter((row) => row.tenant_id === where.tenant_id && !row.deleted_at);
      if (where.title_id) return rows.filter((row) => row.title_id !== null && (where.title_id.in as string[]).includes(row.title_id));
      if (where.id) return rows.filter((row) => (where.id.in as string[]).includes(row.id));
      if (where.reversal_of) return rows.filter((row) => row.reversal_of !== null && (where.reversal_of.in as string[]).includes(row.reversal_of));
      assert.fail("leitura de lançamento sem filtro reconhecido");
    } },
    financialTitleAbatement: { async findMany({ where }: { where: Record<string, any> }) {
      assert.equal(where.tenant_id, scope.tenantId, "o abatimento é lido na organização da volta");
      return ((state.abatements ?? []) as any[]).filter((row) => row.tenant_id === where.tenant_id && where.title_id.in.includes(row.title_id));
    } },
  };
  const base = { async readFacts() { return state.facts; }, async readReconciliation() { return undefined; } };
  return withPrismaReconciliation((() => base) as unknown as ResolveAfterOpenRollbackSources)(tx as never, scope, "pessoa");
}
const measure = async (state: World, capture = emptyCapture) => {
  const snapshot = await sources(state).measureReconciliation!(capture);
  return snapshot && reconcileLegacySnapshot(snapshot);
};
const groupDimension = (money: { totals: readonly { group: string }[] }, match: string) =>
  `parity.money_grupo:${sha256(money.totals.find(({ group }) => group.includes(match))!.group)}`;

test("carga com dinheiro: remede títulos, baixas e saldos por grupo, em centavos; igual aprova", async () => {
  const report = await measure(world());
  assert.equal(report?.status, "ready", JSON.stringify(report?.blockers));
  assert.deepEqual(report?.blockers, []);
  // Uma linha de paridade por grupo (obrigação e baixa), nunca uma soma total do dinheiro.
  const groupRows = report!.parity.filter(({ reportCode }) => reportCode.startsWith("money_grupo:"));
  assert.equal(groupRows.length, 2);
  for (const row of groupRows) {
    assert.equal(row.sourceCents, "10000");
    assert.equal(row.targetCents, "10000");
    assert.equal(row.differenceCents, "0");
  }
  // O saldo do título fecha com as baixas vivas dele, em centavos.
  const balanceRows = report!.parity.filter(({ reportCode }) => reportCode.startsWith("money_saldo:"));
  assert.equal(balanceRows.length, 1);
  assert.equal(balanceRows[0]!.differenceCents, "0");
  // Os efeitos por grupo também fecham em contagem.
  const moneyTable = report!.counts.tables.find(({ sourceTable }) => sourceTable === "rollback_money");
  assert.equal(moneyTable?.sourceCount, 2);
  assert.equal(moneyTable?.closed, true);
});

test("diferença de um centavo em qualquer grupo impede a volta, com o motivo", async () => {
  const state = world();
  (state.entries[0] as any).amount = "99.99"; // baixa adulterada em um centavo
  const report = await measure(state);
  assert.equal(report?.status, "blocked");
  const baseline = baselineOf(paidEffects);
  const blocker = report!.blockers.find((row) => row.dimension === groupDimension(baseline, '"settlement"'));
  assert.ok(blocker, `esperado bloqueio do grupo de baixa: ${JSON.stringify(report!.blockers)}`);
  assert.equal(blocker!.code, "PARITY_UNEXPLAINED");
  assert.equal(blocker!.differenceCents, "1");
  // O saldo do título contra as baixas vivas também acusa o centavo.
  assert.ok(report!.blockers.some((row) => row.dimension.startsWith("parity.money_saldo:")));
});

test("compensação entre grupos não cancela: cada grupo bloqueia pelo próprio centavo", async () => {
  const effects = [
    effect("c1", "obligation", "paid", "2026-11", "10000"), effect("c1", "settlement", "paid", "2026-11", "10000"),
    effect("c2", "obligation", "paid", "2026-12", "20000"), effect("c2", "settlement", "paid", "2026-12", "20000"),
  ];
  const baseline = baselineOf(effects);
  const state: World = {
    ...world(),
    reports: [...rowsFor(countsOnly), ...m04Rows(baseline)],
    maps: [mapRow("FinancialTitle", "t1"), mapRow("FinancialEntry", "e1"), mapRow("FinancialTitle", "t2"), mapRow("FinancialEntry", "e2")],
    titles: [title("t1"), title("t2", { competencia: "2026-12", amount: "200.00", paid_amount: "200.00" })],
    entries: [entry("e1", "t1"), entry("e2", "t2", { competencia: "2026-12", amount: "200.00" })],
  };
  assert.equal((await measure(structuredClone(state)))?.status, "ready", "o mundo antes da compensação aprova");
  // +1 centavo em novembro, −1 centavo em dezembro: a soma total não muda.
  (state.titles[0] as any).amount = "100.01"; (state.titles[0] as any).paid_amount = "100.01"; (state.entries[0] as any).amount = "100.01";
  (state.titles[1] as any).amount = "199.99"; (state.titles[1] as any).paid_amount = "199.99"; (state.entries[1] as any).amount = "199.99";
  const report = await measure(state);
  assert.equal(report?.status, "blocked");
  const blockedGroups = report!.blockers.filter((row) => row.dimension.startsWith("parity.money_grupo:"));
  assert.equal(blockedGroups.length, 4, `cada grupo com diferença bloqueia: ${JSON.stringify(report!.blockers)}`);
  // Pela soma total passaria: os centavos se compensam entre os grupos.
  const groupRows = report!.parity.filter(({ reportCode }) => reportCode.startsWith("money_grupo:"));
  const sum = (pick: "sourceCents" | "targetCents") => groupRows.reduce((total, row) => total + BigInt(row[pick]), 0n);
  assert.equal(sum("sourceCents"), sum("targetCents"));
});

test("lote ou organização trocados: o dinheiro de fora não entra na remedição e bloqueia", async () => {
  const baseline = baselineOf(paidEffects);
  const wrongLot = world();
  for (const map of wrongLot.maps as any[]) map.import_batch_id = otherBatchId;
  const lotReport = await measure(wrongLot);
  assert.equal(lotReport?.status, "blocked", "mapa de outro lote deixa os grupos sem dinheiro");
  assert.ok(lotReport!.blockers.some((row) => row.dimension === groupDimension(baseline, '"obligation"')));
  assert.ok(lotReport!.blockers.some((row) => row.dimension === groupDimension(baseline, '"settlement"')));

  const wrongOrg = world();
  for (const map of wrongOrg.maps as any[]) map.tenant_id = otherTenantId;
  const orgReport = await measure(wrongOrg);
  assert.equal(orgReport?.status, "blocked", "mapa de outra organização deixa os grupos sem dinheiro");
  assert.ok(orgReport!.blockers.some((row) => row.dimension === groupDimension(baseline, '"obligation"')));
});

test("tipo que não se sabe medir continua INDISPONÍVEL, nunca aprovado", async () => {
  const baseline = baselineOf(paidEffects);
  const cases: [string, object[]][] = [
    ["versão de dinheiro desconhecida", m04Rows({ ...baseline, version: "m04_money_parity@9" })],
    ["centavo que não é inteiro", m04Rows({ ...baseline, totals: baseline.totals.map((row, index) => index === 0 ? { ...row, targetCents: "10.5" } : row) })],
    ["grupos vazios", m04Rows({ ...baseline, totals: [] })],
    ["relatório legado com dinheiro", rowsFor({
      ...countsOnly,
      money: [{ settlementKey: "s", recordClass: "production", group: { process: "p", account: "a", month: "2026-12", beneficiary: "b" },
        source: { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" },
        target: { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" } }],
    })],
  ];
  for (const [name, moneyRows] of cases) {
    const state = world();
    state.reports = [...rowsFor(countsOnly), ...moneyRows];
    assert.equal(await measure(state), undefined, name);
  }
  // Baixa do lote sem título do lote: não se sabe atribuir o grupo → indisponível.
  const orphan = world();
  (orphan.entries[0] as any).title_id = null;
  assert.equal(await measure(orphan), undefined);
});

test("estorno: par líquido zero remede; par desequilibrado ou posterior à carga bloqueia", async () => {
  // Na carga o par já estava estornado: o título voltou a aberto e a baixa saiu dos efeitos.
  const openEffects = [effect("c1", "obligation", "open", "2026-11", "10000")];
  const baseline = baselineOf(openEffects);
  const reversed: World = {
    ...world(),
    reports: [...rowsFor(countsOnly), ...m04Rows(baseline)],
    titles: [title("t1", { status: "open", paid_amount: "0.00" })],
    entries: [entry("e1", "t1"), entry("r1", null, { reversal_of: "e1" })],
  };
  assert.equal((await measure(structuredClone(reversed)))?.status, "ready", "par líquido zero aprova");

  const unbalanced = structuredClone(reversed);
  (unbalanced.entries[1] as any).amount = "99.99"; // contrapartida de um centavo a menos
  const unbalancedReport = await measure(unbalanced);
  assert.equal(unbalancedReport?.status, "blocked");
  const estornoBlocker = unbalancedReport!.blockers.find((row) => row.dimension === `parity.money_estorno:${sha256("r1")}`);
  assert.ok(estornoBlocker, `esperado bloqueio do par de estorno: ${JSON.stringify(unbalancedReport!.blockers)}`);
  assert.equal(estornoBlocker!.differenceCents, "1");

  // Estorno lançado depois da carga tira a baixa do grupo: o grupo acusa a falta.
  const afterLoad = world(); // linha de base paga, com a baixa medida
  afterLoad.entries.push(entry("r1", null, { reversal_of: "e1" }));
  const afterLoadReport = await measure(afterLoad);
  assert.equal(afterLoadReport?.status, "blocked");
  assert.ok(afterLoadReport!.blockers.some((row) => row.dimension === groupDimension(baselineOf(paidEffects), '"settlement"')));
});

test("recibos da captura remeídos um a um: compensação entre valores bloqueia", async () => {
  const capture = planAfterOpenCapture(scope, t0, [payment("p1", 700), payment("p2", 300)]);
  const state = world();
  state.facts = [payment("p1", 701), payment("p2", 299)]; // mesmos recibos, mesma soma, valores trocados
  const snapshot = await sources(state).measureReconciliation!(capture);
  assert.ok(snapshot, "a remedição continua disponível; o que mudou foi o valor de cada recibo");
  const report = reconcileLegacySnapshot(snapshot);
  assert.equal(report.status, "blocked");
  assert.ok(report.blockers.some((row) => row.dimension === "counts.rollback_facts"),
    `a soma não compensa a troca por recibo: ${JSON.stringify(report.blockers)}`);
  assert.deepEqual(report.parity.find(({ reportCode }) => reportCode === "rollback_total")?.differenceCents, "0",
    "pela soma total nada apareceria — é justamente o que a remedição por recibo impede");
});

test("título quitado com abatimento: o saldo compara só o que entrou no caixa e a volta não trava", async () => {
  const effects = [effect("c1", "obligation", "paid", "2026-11", "10000"), effect("c1", "settlement", "paid", "2026-11", "9000")];
  const state: World = {
    ...world(),
    reports: [...rowsFor(countsOnly), ...m04Rows(baselineOf(effects))],
    titles: [title("t1", { paid_amount: "90.00", abatement_amount: "10.00" })],
    entries: [entry("e1", "t1", { amount: "90.00" })],
  };
  const report = await measure(structuredClone(state));
  assert.deepEqual([report?.status, report?.blockers], ["ready", []]);
  // O abatimento não encobre dinheiro: um centavo a menos na baixa continua aparecendo no saldo.
  (state.entries[0] as any).amount = "89.99";
  assert.ok((await measure(state))!.blockers.some(({ dimension }) => dimension.startsWith("parity.money_saldo:")));
});

const before = new Date(Date.parse(t0) - 1);
const after = new Date(t0); // o instante exato da abertura já é operação
test("o que nasceu depois de abrir não entra na linha de base: o grupo volta ao que era na abertura", async () => {
  const load = (status: string, ...settled: M04ReconciliationMoneyEffect[]) =>
    [...rowsFor(countsOnly), ...m04Rows(baselineOf([effect("c1", "obligation", status, "2026-11", "10000"), ...settled]))];
  const old = (id: string, over = {}) => entry(id, "t1", { created_at: before, ...over });
  const recent = (id: string, titleId: string | null, over = {}) => entry(id, titleId, { created_at: after, ...over });
  const cases: [string, Partial<World>][] = [
    ["título aberto pago depois", {
      reports: load("open"), maps: [mapRow("FinancialTitle", "t1")], entries: [recent("n1", "t1")],
    }],
    ["título pago em parte e quitado depois", {
      reports: load("partially_paid", effect("c1", "settlement", "partially_paid", "2026-11", "4000")),
      entries: [old("e1", { amount: "40.00" }), recent("n1", "t1", { amount: "60.00" })],
    }],
    ["baixa da carga estornada depois", {
      reports: load("paid", effect("c1", "settlement", "paid", "2026-11", "10000")),
      titles: [title("t1", { status: "open", paid_amount: "0.00" })],
      entries: [old("e1"), recent("r1", null, { reversal_of: "e1" })],
    }],
  ];
  for (const [name, change] of cases) {
    const state = { ...world(), ...change };
    const report = await measure(state);
    assert.deepEqual([report?.status, report?.blockers], ["ready", []], name);
    // Nada some: o saldo do título inclui a baixa nova, então um centavo dela aparece.
    const last = state.entries.at(-1) as any;
    last.amount = "0.01";
    assert.equal((await measure(state))?.status, "blocked", `${name}: valor novo adulterado`);
  }
  // A mesma baixa, gravada antes de abrir, não é operação: é um efeito a mais na carga.
  const extra = { ...world(), reports: load("open"), maps: [mapRow("FinancialTitle", "t1")], entries: [old("n1")] };
  assert.equal((await measure(extra))?.status, "blocked");
});

test("abatimento mudado depois de abrir: a situação da abertura usa o abatimento que valia nela", async () => {
  const effects = (status: string, cents: string) => [...rowsFor(countsOnly), ...m04Rows(baselineOf([
    effect("c1", "obligation", status, "2026-11", "10000"), effect("c1", "settlement", status, "2026-11", cents)]))];
  const abatement = (id: string, over = {}) => ({
    id, tenant_id: scope.tenantId, title_id: "t1", settlement_entry_id: "e1", amount: "10.00", reverses_abatement_id: null, created_at: before, ...over,
  });
  const settled = entry("e1", "t1", { amount: "90.00", created_at: before });
  const undone: Partial<World> = {
    // Quitado com 90,00 e 10,00 de abatimento; a baixa e o abatimento foram desfeitos depois de abrir.
    reports: effects("paid", "9000"), titles: [title("t1", { status: "open", paid_amount: "0.00", abatement_amount: "0.00" })],
    entries: [settled, entry("r1", null, { amount: "90.00", reversal_of: "e1", created_at: after })],
    abatements: [abatement("a1"), abatement("a2", { settlement_entry_id: "r1", reverses_abatement_id: "a1", created_at: after })],
  };
  const given: Partial<World> = {
    // Pago em parte na abertura; o resto foi quitado com abatimento depois.
    reports: effects("partially_paid", "9000"), titles: [title("t1", { paid_amount: "95.00", abatement_amount: "5.00" })],
    entries: [settled, entry("n1", "t1", { amount: "5.00", created_at: after })],
    abatements: [abatement("a1", { amount: "5.00", settlement_entry_id: "n1", created_at: after })],
  };
  const redone: Partial<World> = {
    // Desfeito e dado de novo depois de abrir: vale o de antes, não a soma.
    ...undone, titles: [title("t1", { paid_amount: "90.00", abatement_amount: "10.00" })],
    entries: [...undone.entries!, entry("n1", "t1", { amount: "90.00", created_at: after })],
    abatements: [...undone.abatements!, abatement("a3", { settlement_entry_id: "n1", created_at: after })],
  };
  for (const [name, change] of [["desfeito", undone], ["dado", given], ["refeito", redone]] as const) {
    const report = await measure({ ...world(), ...change });
    assert.deepEqual([report?.status, report?.blockers], ["ready", []], name);
  }
  // Desfeito antes de abrir não valia na abertura: a carga que o dizia quitado aparece como diferença.
  const old = { ...world(), ...undone, abatements: [abatement("a1"), abatement("a2", { reverses_abatement_id: "a1" })] };
  assert.equal((await measure(old))?.status, "blocked");
  // Abatimento de outra organização não entra na conta.
  const foreign = { ...world(), ...undone, abatements: (undone.abatements as any[]).map((row) => ({ ...row, tenant_id: otherTenantId })) };
  assert.equal((await measure(foreign))?.status, "blocked");
  // Reversão que aponta um abatimento desconhecido: não se sabe medir.
  const orphan = { ...world(), ...undone, abatements: [abatement("a2", { reverses_abatement_id: "outro", created_at: after })] };
  assert.equal(await measure(orphan), undefined);
});

test("valor composto soma as células com o sinal de cada uma, em centavos", async () => {
  const tables = [...countsOnly.tables, { sourceTable: "m10_pagamentos", sourceKeys: ["1", "2"], preservedKeys: ["1", "2"], heldKeys: [], structureOnlyKeys: [] }];
  const cell = (sourceKey: string, negative: boolean) => ({ sourceTable: "m10_pagamentos", sourceColumn: "pag_pago", sourceKey, negative });
  const parity = [{ reportCode: "m13_07.result.2026-11.org.net_result", sourceCents: "-2001", targetCents: "-2001", cells: [cell("1", false), cell("2", true)] }];
  const state = (second: string): World => ({
    ...world(), reports: rowsFor({ ...countsOnly, tables, parity }),
    records: [...world().records, record("m10_pagamentos", "1", { pag_pago: "10.00" }), record("m10_pagamentos", "2", { pag_pago: second })],
  });
  assert.equal((await measure(state("30.01")))?.status, "ready");
  const [blocker] = (await measure(state("30.02")))!.blockers;
  assert.deepEqual([blocker?.dimension, blocker?.differenceCents], ["parity.m13_07.result.2026-11.org.net_result", "1"]);
  // Célula de valor zero trocada por outra linha: a soma não muda, e a falta aparece.
  const zero = state("0.00");
  Object.assign(zero, { reports: rowsFor({ ...countsOnly, tables, parity: [{ ...parity[0]!, sourceCents: "1000", targetCents: "1000" }] }) });
  assert.equal((await measure(zero))?.status, "ready");
  Object.assign(zero.records.at(-1)!, { source_key: "3" });
  const swapped = await measure(zero);
  assert.deepEqual([swapped?.status, swapped?.blockers.some((row) => JSON.stringify(row).includes("legacy_composed"))], ["blocked", true]);
});
