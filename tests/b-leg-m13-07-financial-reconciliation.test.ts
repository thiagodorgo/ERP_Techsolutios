import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { buildFinancialResult, type CashFlowProjectionResult } from "../src/modules/reports/index.js";
import { financialComplementsCode, isFinancialComplementsCode } from "../src/modules/reports/financial-complements.code.js";
import { rereadableComplement } from "../src/modules/legacy-import/rollback-readability.js";
import { FINANCIAL_COMPLEMENTS_MANIFEST, appendFinancialComplementsParity, reconcileFinancialAuditPrint } from "../src/modules/reports/index.js";

const result = buildFinancialResult(
  { tenantId: "org-a", yardIds: new Set(["yard-a"]), competence: "2026-12", currency: "BRL" },
  [],
  { classifyCost: () => undefined, isAuctionReceived: () => false },
);

const flows = { confirmedIn: "0.10", confirmedOut: "0.20", forecastIn: "0.30", forecastOut: "0.40" };
const projection: CashFlowProjectionResult = {
  period: { from: "2026-12-01", to: "2026-12-01", timezone: "America/Sao_Paulo" },
  currency: "BRL", consolidated: true, openingConfirmedBalance: "1.00",
  totals: flows,
  overdueOpen: { receivable: "0.00", payable: "0.00", count: 0 },
  days: [{ ...flows, date: "2026-12-01", confirmedBalance: "0.90", projectedBalance: "0.80" }],
};

const snapshot: LegacyReconciliationSnapshot = {
  batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], media: [], fiscal: [],
  parity: [{ reportCode: "existing.report", sourceCents: "0", targetCents: "0" }],
};

const resultCodes = [
  "revenue.removal", "revenue.daily", "revenue.auction",
  "variable_costs.total", "gross_result", "fixed_costs.total", "net_result",
];
const flowCodes = ["confirmed_in", "confirmed_out", "forecast_in", "forecast_out"];
const day = "2026-12-01";
const scope = { kind: "selection", yardIds: ["yard-a"] } as const;
const resultPrefix = "m13_07.result.2026-12.90271bdf";
const flowPrefix = `m13_07.cash_flow.${day}_${day}.90271bdf`;

function source() {
  return new Map([
    ...resultCodes.map((field) => [`${resultPrefix}.${field}`, "0"] as const),
    ...flowCodes.map((field, index) => [`${flowPrefix}.${day}.${field}`, String(10 * (index + 1))] as const),
    [`${flowPrefix}.${day}.projected_balance`, "80"],
    ...flowCodes.map((field, index) => [`${flowPrefix}.total.${field}`, String(10 * (index + 1))] as const),
  ]);
}

test("T-C01/T-C05 enumera os campos de Resultado e produz paridade diária e total do fluxo", () => {
  assert.equal(FINANCIAL_COMPLEMENTS_MANIFEST.version, "financial_complements@1");
  assert.deepEqual(FINANCIAL_COMPLEMENTS_MANIFEST.result, resultCodes);
  const next = appendFinancialComplementsParity(snapshot, source(), result, projection, scope);
  assert.deepEqual(next.parity.slice(1).map(({ reportCode }) => reportCode), [...source().keys()]);
  assert.ok(next.parity.every(({ sourceCents, targetCents }) => sourceCents === targetCents));
  assert.equal(next.money, snapshot.money);
  assert.deepEqual(next.parity[0], snapshot.parity[0]);
  assert.equal(snapshot.parity.length, 1);
});

test("T-C03 bloqueia diferenca de um centavo", () => {
  const values = source();
  values.set(`${flowPrefix}.${day}.projected_balance`, "81");
  const next = appendFinancialComplementsParity(snapshot, values, result, projection, scope);
  assert.ok(reconcileLegacySnapshot(next).blockers.some(
    ({ code, dimension }) => code === "PARITY_UNEXPLAINED" && dimension === `parity.${flowPrefix}.${day}.projected_balance`,
  ));
});

test("T-C05 recusa paridade quando as duas fontes omitem um dia do período", () => {
  const truncated = {
    ...projection,
    period: { ...projection.period, to: "2026-12-02" },
  };
  assert.throws(
    () => appendFinancialComplementsParity(snapshot, source(), result, truncated, scope),
    /financial_complements_incomplete/,
  );
});

test("T-C05 só compara dias do fluxo no fuso contábil de São Paulo", () => {
  const utcProjection = { ...projection, period: { ...projection.period, timezone: "UTC" } };
  assert.throws(
    () => appendFinancialComplementsParity(snapshot, source(), result, utcProjection, scope),
    /financial_complements_incomplete/,
  );
  assert.equal(snapshot.parity.length, 1);
});

test("T-C04/T-C07 pendência e fonte incompleta não viram paridade publicada", () => {
  assert.throws(() => appendFinancialComplementsParity(snapshot, source(), {
    ...result, status: "classification_pending", held: { count: 1, amount: "0.01" },
  }, projection, scope), /financial_complements_incomplete/);
  const values = source();
  values.delete(`${resultPrefix}.net_result`);
  assert.throws(() => appendFinancialComplementsParity(snapshot, values, result, projection, scope), /financial_complements_fields_mismatch/);
  assert.throws(() => appendFinancialComplementsParity(snapshot, source(), result, {
    ...projection, days: [{ ...projection.days[0]!, projectedBalance: null }],
  }, scope), /financial_complements_incomplete/);
});


const auditFields = ["organization", "period", "collaborator", "date", "time", "description", "group_count", "total_count"];
const initialAudit = {
  fields: auditFields,
  countByGroup: new Map([[0, 3], [1, 2]]),
  total: 5,
};

test("T-C06 reconcilia contagens do impresso de auditoria", () => {
  assert.deepEqual(reconcileFinancialAuditPrint(initialAudit, initialAudit), {
    version: "financial_audit_print@1",
    matches: true,
    fieldOrderMatches: true,
    differentGroupCount: 0,
    totalMatches: true,
  });
  const shifted = { ...initialAudit, countByGroup: new Map([[0, 2], [1, 3]]) };
  assert.deepEqual(reconcileFinancialAuditPrint(initialAudit, shifted), {
    version: "financial_audit_print@1",
    matches: false,
    fieldOrderMatches: true,
    differentGroupCount: 2,
    totalMatches: true,
  });
  const missing = { ...initialAudit, countByGroup: new Map([[0, 3]]), total: 3 };
  assert.equal(reconcileFinancialAuditPrint(initialAudit, missing).differentGroupCount, 1);
  assert.equal(reconcileFinancialAuditPrint(initialAudit, missing).totalMatches, false);
});

test("T-C02/T-C07 exige a ordem dos campos e não publica identidades", () => {
  const swapped = { ...initialAudit, fields: [...auditFields.slice(0, 3), "time", "date", ...auditFields.slice(5)] };
  assert.equal(reconcileFinancialAuditPrint(swapped, swapped).fieldOrderMatches, false);
  assert.equal(reconcileFinancialAuditPrint(initialAudit, swapped).matches, false);
  assert.throws(
    () => reconcileFinancialAuditPrint(initialAudit, { ...initialAudit, total: 3 }),
    /financial_audit_print_invalid_count/,
  );
  const extra = {
    ...initialAudit,
    countByGroup: new Map([[0, 3], [1, 2], [25, 1]]),
    total: 6,
    rawMetadata: "Dado fictício do colaborador",
  };
  const compared = reconcileFinancialAuditPrint(initialAudit, extra);
  assert.equal(compared.differentGroupCount, 1);
  assert.deepEqual(Object.keys(compared), ["version", "matches", "fieldOrderMatches", "differentGroupCount", "totalMatches"]);
});

test("o código da paridade leva período e recorte, e o mesmo recorte dá o mesmo código em qualquer ordem", () => {
  const code = (yardIds: readonly string[], branchId?: string) =>
    financialComplementsCode("result", "2026-12", { kind: "selection", yardIds, ...(branchId ? { branchId } : {}) }, "revenue.total");
  assert.equal(code(["a", "b"]), code(["b", "a", "a"]));
  assert.equal(new Set([code(["a"]), code(["b"]), code(["a"], "f"), code([], "a")]).size, 4);
  assert.equal(financialComplementsCode("result", "2026-12", { kind: "organization" }, "net_result"), "m13_07.result.2026-12.org.net_result");
  assert.throws(() => code([]), /financial_complements_scope_required/);
  for (const period of ["2026-13", "2026", "", "2026-12-01_2026-12-31"]) {
    assert.throws(() => financialComplementsCode("result", period, { kind: "organization" }, "net_result"), /financial_complements_code_invalid/, period);
  }
  // A maior classe de custo fixo ainda cabe no limite de 100 caracteres do código.
  assert.equal(financialComplementsCode("result", "2026-12", scope, `fixed_costs.by_class.${"a".repeat(48)}`).length, 100);
  for (const old of ["m13-07.result.net_result", "m13_07.result.net_result", "m13_07.result.2026-12.net_result", "m13_07.cash_flow.2026-12.org.total.confirmed_in"]) {
    assert.equal(isFinancialComplementsCode(old), false, old);
  }
});

test("a composição acompanha o valor no relatório sem a chave da origem, e só com ela o complemento é relido", () => {
  const tables = [{ sourceTable: "m10_pagamentos", sourceKeys: ["chave-1"], preservedKeys: ["chave-1"], heldKeys: [], structureOnlyKeys: [] }];
  const cell = { sourceTable: "m10_pagamentos", sourceColumn: "pag_pago", sourceKey: "chave-1" };
  const code = `${flowPrefix}.${day}.confirmed_in`;
  const cells = new Map([[code, [cell]], [`${flowPrefix}.total.confirmed_out`, []], [`${resultPrefix}.net_result`, []]]);
  const report = reconcileLegacySnapshot(appendFinancialComplementsParity({ ...snapshot, tables }, source(), result, projection, scope, cells));
  const row = (reportCode: string) => report.parity.find((parity) => parity.reportCode === reportCode)!;
  assert.deepEqual(rereadableComplement(report, row(code))?.map(({ table, column, negative }) => [table, column, negative]), [["m10_pagamentos", "pag_pago", false]]);
  assert.doesNotMatch(JSON.stringify(row(code)), /chave-1/);
  assert.deepEqual(rereadableComplement(report, row(`${resultPrefix}.net_result`)), [], "zero composto de nada é zero");
  assert.equal(rereadableComplement(report, row(`${flowPrefix}.total.confirmed_out`)), undefined, "valor sem célula nenhuma");
  assert.equal(rereadableComplement(report, row(`${flowPrefix}.total.confirmed_in`)), undefined, "sem composição");
  assert.equal(rereadableComplement({ ...report, counts: { ...report.counts, tables: [] } }, row(code)), undefined, "tabela sem linha guardada");
  assert.throws(() => appendFinancialComplementsParity(snapshot, source(), result, projection, scope, new Map([["m13_07.outro", [cell]]])),
    /financial_complements_fields_mismatch/);
});
