import assert from "node:assert/strict";
import test from "node:test";

import { computeSnapshotBody } from "../src/modules/financial-period-closes/financial-period-close.snapshot.js";
import { computeFinancialSummary, type EntryRow } from "../src/modules/financial-summary/index.js";

// B-61 — a quitação estornada e o estorno não entram em entradas nem em saídas do mês.
const NOW = new Date("2027-01-15T12:00:00-03:00");
const summary = (entries: readonly EntryRow[]) =>
  computeFinancialSummary({ titles: [], entries, cheques: [], accounts: [{ openingBalance: 0, inflow: 500, outflow: 100 }], currency: "BRL", now: NOW });

const original: EntryRow = { id: "a", direction: "in", amount: 100, competencia: "2027-01", paymentMethod: "pix" };
const estorno: EntryRow = { id: "b", reversalOf: "a", direction: "out", amount: 100, competencia: "2027-01", paymentMethod: "pix" };
const venda: EntryRow = { id: "c", direction: "in", amount: 400, competencia: "2027-01", paymentMethod: "pix" };

test("B-61: o par do mesmo mês sai do mês, dos 6 meses e do meio; o saldo não muda", () => {
  const result = summary([original, estorno, venda]);
  assert.deepEqual(result.settledThisMonth, { competencia: "2027-01", inflow: 400, outflow: 0 });
  assert.deepEqual(result.cashFlow.at(-1), { competencia: "2027-01", inflow: 400, outflow: 0 });
  assert.deepEqual(result.settledByPaymentMethod.find((item) => item.paymentMethod === "pix"), { paymentMethod: "pix", inflow: 400, outflow: 0, net: 400, entryCount: 1 });
  assert.equal(result.cash.totalBalance, 400);
});

test("B-61: estorno em outro mês conta no mês dele, e o mês do original não muda", () => {
  const result = summary([{ ...original, competencia: "2026-12" }, estorno, venda]);
  assert.deepEqual(result.settledThisMonth, { competencia: "2027-01", inflow: 400, outflow: 100 });
  assert.deepEqual(result.cashFlow.at(-2), { competencia: "2026-12", inflow: 100, outflow: 0 });
});

test("B-61: estorno sem o original na leitura continua contando", () => {
  assert.equal(summary([estorno, venda]).settledThisMonth.outflow, 100);
});

test("B-61: o retrato do fechamento mostra o líquido e guarda o material bruto de conferência", () => {
  const rows = [original, estorno, venda].map((entry) => ({ ...entry, reconciled: true }));
  const body = computeSnapshotBody([], rows, { period: "2027-01", computedAt: "", closedBy: null, forced: false, forcedReason: null });
  assert.deepEqual(body.entries, { in: { count: 1, sumAmount: 400 }, out: { count: 0, sumAmount: 0 }, net: 400 });
  assert.deepEqual(body.material.entries, { in: { count: 2, sumAmount: 500 }, out: { count: 1, sumAmount: 100 }, net: 400 });
});
