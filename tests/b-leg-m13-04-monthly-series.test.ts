import test from "node:test";
import assert from "node:assert/strict";
import { buildMonthlySeries } from "../src/modules/reports/billing/billing-monthly.js";

test("série de doze competências inclui meses vazios e totais assinados", () => {
  const series = buildMonthlySeries("2026-02", [
    { competence: "2026-02", amount: "10.00", currency: "BRL" },
    { competence: "2026-02", amount: "-2.50", currency: "BRL" },
    { competence: "2025-03", amount: "1.00", currency: "BRL" },
  ]);
  assert.equal(series.length, 12);
  assert.deepEqual(series[0], { competence: "2025-03", total: "1.00", currency: "BRL" });
  assert.deepEqual(series[1], { competence: "2025-04", total: "0.00", currency: null });
  assert.deepEqual(series[11], { competence: "2026-02", total: "7.50", currency: "BRL" });
});
