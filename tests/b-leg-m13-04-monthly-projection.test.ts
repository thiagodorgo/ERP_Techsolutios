import test from "node:test";
import assert from "node:assert/strict";
import { projectMonthlyDailies } from "../src/modules/reports/billing/billing-monthly.js";

test("competência seleciona dez diárias e ajuste de diária pela referência corrigida", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, kind: "DAILY", refDate: `2026-02-${String(i + 1).padStart(2, "0")}`, processId: "p", amount: "10.00", currency: "BRL", adjustmentOf: null }));
  const result = projectMonthlyDailies([...rows, { id: "a", kind: "ADJUSTMENT", refDate: "2026-02-28", processId: "p", amount: "-2.00", currency: "BRL", adjustmentOf: "d0" }, { id: "outside", kind: "DAILY", refDate: "2026-03-01", processId: "p", amount: "10.00", currency: "BRL", adjustmentOf: null }], "2026-02");
  assert.equal(result.days, 10);
  assert.equal(result.totals.total, "98.00");
});
