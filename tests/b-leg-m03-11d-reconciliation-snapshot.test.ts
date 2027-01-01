// B-LEG-M03-11 (F11d) — o retrato do M03 sai da leitura do legado capturado e do que o lote guardou, sem supor moeda,
// obrigação ou estado. O motor real decide: cada espera e cada centavo de diferença bloqueiam.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildM03ReconciliationSnapshot, listM03ReconciliationHolds, type M03MirrorRow, type M03MoneyRow, type M03ReconciliationInput,
} from "../src/modules/legacy-import/importers/m03.reconciliation.js";
import { toLegacyM10ReconciliationSnapshot, transformLegacyM10PaymentsFiscal } from "../src/modules/legacy-import/importers/m10.import.js";
import { composeEvidenceSnapshot } from "../src/modules/legacy-import/financial-evidence.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { LEGACY_RECONCILIATION_M06_VERSION } from "../src/modules/legacy-import/reconciliation.types.js";
import { unreadableAfterOpening } from "../src/modules/legacy-import/rollback-readability.js";

const BATCH = "8f8f8f8f-1111-4111-8111-111111111111";
const payment = (id: string, process: string, paid: string) => ({
  pag_id: id, pag_processo: process, pag_conta: "conta-1", pag_mes: "2026-11", pag_beneficiario: "ben",
  pag_calculado: paid, pag_cobrado: paid, pag_pago: paid, pag_liquido: paid, pag_estornado: "0.00", pag_saldo: "0.00", pag_data: "2026-11-10",
});
const refund = { est_id: "9", est_processo: "p1", est_conta: "conta-3", est_mes: "2026-11", est_beneficiario: "ben", est_valor: "30.00", est_data: "2026-11-12" };
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Row = Mutable<M03MoneyRow> & { payload: Record<string, unknown> };
type Case = { base: M03ReconciliationInput["base"]; source: Row[]; target: Row[]; mirrors: Mutable<M03MirrorRow>[] };

/** Duas pernas da mesma obrigação, outra obrigação e um estorno, iguais dos dois lados. */
function input(change: (item: Case) => void = () => {}): Case {
  const payments = [payment("1", "p1", "100.00"), payment("2", "p1", "50.50"), payment("3", "p2", "10.00")];
  // Pernas e estorno diferem na conta: a conta geral do M10 recusa dois valores no mesmo processo, conta, mês e beneficiário.
  payments[1]!.pag_conta = "conta-2";
  const base = toLegacyM10ReconciliationSnapshot(BATCH, transformLegacyM10PaymentsFiscal({ payments, stornos: [refund] }));
  const named = { currency: "BRL", state: "paid" };
  const rows = (): Row[] => structuredClone([
    { table: "m10_pagamentos", payload: payments[0]!, obligationKey: "o1", settlementKey: "perna-1", ...named },
    { table: "m10_pagamentos", payload: payments[1]!, obligationKey: "o1", settlementKey: "perna-2", ...named },
    { table: "m10_pagamentos", payload: payments[2]!, obligationKey: "o2", settlementKey: "perna-1", ...named },
    { table: "m10_estornos", payload: refund, obligationKey: "o1", settlementKey: "estorno-1", ...named },
  ]);
  const item: Case = { base, source: rows(), target: rows(), mirrors: [] };
  change(item);
  return item;
}
const m03Blocked = (item: Case) => reconcileLegacySnapshot(buildM03ReconciliationSnapshot(item)).status;

test("os seis valores fecham por moeda e grupo, com duas pernas da mesma obrigação, e a volta sabe reler cada célula", () => {
  const item = input();
  const before = structuredClone(item);
  const snapshot = buildM03ReconciliationSnapshot(item);
  assert.deepEqual(item, before, "a entrada não muda");
  assert.deepEqual(listM03ReconciliationHolds(item), []);
  const report = reconcileLegacySnapshot(snapshot);
  assert.equal(report.status, "ready", JSON.stringify(report.blockers));
  assert.deepEqual(report.money.m03!.currencies.map(({ currency, totals }) => [currency, totals.paid.targetCents, totals.refunded.targetCents]), [["BRL", "16050", "3000"]]);
  assert.equal(report.money.m03!.groups.length, 4, "três contas da primeira obrigação e a segunda obrigação");
  assert.deepEqual(unreadableAfterOpening(report), []);
  assert.deepEqual(composeEvidenceSnapshot(snapshot, {}, []).missing, [], "o montador da evidência usa as células daqui");
  assert.equal(snapshot.m03Money!.source.some(({ cells }) => cells), false);
});

test("um centavo, a moeda, o estado ou a obrigação diferente entre os lados bloqueia", () => {
  const cases: [string, (row: Row) => void][] = [
    ["um centavo", (row) => { row.payload.pag_saldo = "0.01"; }],
    ["moeda", (row) => { row.currency = "USD"; }],
    ["estado", (row) => { row.state = "open"; }],
    ["obrigação", (row) => { row.obligationKey = "o9"; }],
    ["perna", (row) => { row.settlementKey = "perna-9"; }],
    ["beneficiário", (row) => { row.payload.pag_beneficiario = "outro"; }],
  ];
  for (const [name, change] of cases) {
    const item = input(({ target }) => change(target[2]!));
    assert.deepEqual(listM03ReconciliationHolds(item), [], name);
    assert.equal(m03Blocked(item), "blocked", name);
  }
});

test("o que a origem não informa vai para a espera com o motivo, bloqueia e não vira valor", () => {
  const cases: [string, (row: Row) => void][] = [
    ["currency_unknown", (row) => { delete row.currency; }],
    ["currency_unknown", (row) => { row.currency = "R$"; }],
    ["obligation_unknown", (row) => { row.obligationKey = " "; }],
    ["settlement_unknown", (row) => { delete row.settlementKey; }],
    ["state_unknown", (row) => { delete row.state; }],
    ["amount_invalid", (row) => { row.payload.pag_pago = "1.234,56"; }],
    ["amount_invalid", (row) => { row.payload.pag_pago = null; }],
    ["group_incomplete", (row) => { row.payload.pag_mes = "11/2026"; }],
    ["group_incomplete", (row) => { row.payload.pag_processo = ""; }],
  ];
  for (const [reason, change] of cases) {
    // O mesmo defeito dos dois lados nunca certifica paridade.
    const item = input(({ source, target }) => { change(source[2]!); change(target[2]!); });
    assert.deepEqual(listM03ReconciliationHolds(item), (["source", "target"] as const).map((side) => ({ side, table: "m10_pagamentos", key: "3", reason })), reason);
    const report = reconcileLegacySnapshot(buildM03ReconciliationSnapshot(item));
    assert.equal(report.status, "blocked", reason);
    assert.equal(report.money.m03!.incompleteFacts, 2, reason);
    assert.equal(report.money.m03!.currencies[0]!.totals.paid.sourceCents, "15050", reason);
  }
});

test("linha que some, sobra ou se repete não passa calada", () => {
  const holds = (change: (item: Case) => void) => {
    const item = input(change);
    assert.equal(m03Blocked(item), "blocked");
    return listM03ReconciliationHolds(item).map(({ side, key, reason }) => `${side}:${key}:${reason}`);
  };
  assert.deepEqual(holds(({ source }) => { source.pop(); }), ["source:9:row_missing"]);
  assert.deepEqual(holds(({ target }) => { target.shift(); }), ["target:1:row_missing"]);
  assert.deepEqual(holds(({ source, target }) => { source.shift(); target.shift(); }), ["source:1:row_missing", "target:1:row_missing"], "faltar nos dois lados também bloqueia");
  assert.deepEqual(holds(({ source }) => { source.push(source[0]!); }), ["source:1:row_repeated"]);
  assert.deepEqual(holds(({ target }) => { target.push({ ...target[0]!, payload: payment("77", "p1", "1.00") }); }), ["target:77:row_not_loaded"]);
});

test("extrato e conta da mesma liquidação não viram outra receita; sem vínculo ou com outro valor, espera", () => {
  const settles = { obligationKey: "o1", settlementKey: "perna-1", currency: "BRL" };
  const plain = reconcileLegacySnapshot(buildM03ReconciliationSnapshot(input()));
  const linked = input(({ mirrors }) => {
    mirrors.push({ table: "conta_corrente", key: "c1", value: "100.00", settles }, { table: "contas", key: "t1", value: "100", settles });
  });
  assert.deepEqual(reconcileLegacySnapshot(buildM03ReconciliationSnapshot(linked)), plain, "o dinheiro é contado uma vez");
  for (const [reason, mirror] of [
    ["mirror_unlinked", { value: "100.00" }],
    ["mirror_unlinked", { value: "100.00", settles: { ...settles, currency: "USD" } }],
    ["mirror_amount_mismatch", { value: "100.01", settles }],
    ["amount_invalid", { value: "", settles }],
    ["amount_invalid", { value: "1.000,00", settles }],
  ] as const) {
    const item = input(({ mirrors }) => { mirrors.push({ table: "conta_corrente", key: "c1", ...mirror }); });
    assert.deepEqual(listM03ReconciliationHolds(item), [{ side: "source", table: "conta_corrente", key: "c1", reason }]);
    assert.equal(m03Blocked(item), "blocked", reason);
  }
});

test("só aceita as tabelas do legado e um retrato da carga ainda sem o M03", () => {
  const projection = input(({ source }) => { source.push({ ...source[0]!, table: "financial_titles" as never }); });
  assert.throws(() => buildM03ReconciliationSnapshot(projection), /table_invalid/, "projeção do ERP não é segunda linha de origem");
  const done = input();
  assert.throws(() => buildM03ReconciliationSnapshot({ ...done, base: buildM03ReconciliationSnapshot(done) }), /base_invalid/);
  assert.throws(() => buildM03ReconciliationSnapshot({ ...done, base: { ...done.base, reportVersion: LEGACY_RECONCILIATION_M06_VERSION } }), /base_invalid/);
});

test("T-D01-D01 contas listadas na carga exigem evidência monetária mesmo quando o bloco bills foi omitido", () => {
  for (const sourceTable of ["contas", "m04fin__contas"]) {
    const item = input();
    item.base = { ...item.base, tables: [...item.base.tables, {
      sourceTable, sourceKeys: ["bill-1"], preservedKeys: ["bill-1"], heldKeys: [], structureOnlyKeys: [],
    }] };
    assert.equal(m03Blocked(item), "blocked", sourceTable);
    assert.deepEqual(listM03ReconciliationHolds(item), [
      { side: "source", table: "contas", key: "bill-1", reason: "row_missing" },
    ]);
  }
  assert.equal(m03Blocked(input()), "ready", "lote sem contas permanece compatível");
});
