import assert from "node:assert/strict";
import test from "node:test";

import { buildFinancialResult, type FinancialResultEffect } from "../src/modules/reports/index.js";

const scope = { tenantId: "org-a", yardIds: new Set(["yard-a"]), competence: "2026-12", currency: "BRL" };
const policy = {
  classifyCost: (key: string) => key === "c1" ? { kind: "fixed" as const, code: "rent", label: "Aluguel" }
    : key === "c2" ? { kind: "variable" as const } : undefined,
  isAuctionReceived: (effectKey: string) => effectKey === "auction-proven",
};

function effect(key: string, kind: FinancialResultEffect["kind"], cents: bigint, overrides: Partial<FinancialResultEffect> = {}): FinancialResultEffect {
  return { key, kind, cents, tenantId: "org-a", yardId: "yard-a", competence: "2026-12", currency: "BRL", source: "live", ...overrides };
}

test("T-A02/T-A03/T-A06 limita receitas, aplica a classificação explícita e totaliza centavos por pátio", () => {
  const result = buildFinancialResult(scope, [
    effect("removal", "removal", 9007199254740993n),
    effect("daily", "daily", 20n, { source: "historical" }),
    effect("auction-proven", "auction", 5n),
    effect("sales", "other_revenue", 1000n),
    effect("rent", "cost", 8n, { classificationKey: "c1" }),
    effect("fuel", "cost", 3n, { classificationKey: "c2" }),
    effect("other-yard", "daily", 100n, { yardId: "yard-b" }),
    effect("other-org", "daily", 100n, { tenantId: "org-b" }),
    effect("other-month", "daily", 100n, { competence: "2026-11" }),
  ], policy);
  assert.deepEqual(result.totals, {
    revenue: "90071992547410.18",
    variableCosts: "0.03",
    grossResult: "90071992547410.15",
    fixedCosts: "0.08",
    netResult: "90071992547410.07",
  });
  assert.equal(result.rows.find(({ code }) => code === "fixed_costs.by_class.rent")?.amount, "0.08");
  assert.deepEqual(result.lineage, { liveRows: 4, historicalRows: 1, reportVersion: "financial_result@1" });
});

test("T-A04/T-A07 mantém efeito não confirmado e custo sem classificação fora do total", () => {
  const result = buildFinancialResult(scope, [
    effect("auction-pending", "auction", 15n),
    effect("pending", "daily", 20n, { held: true }),
    effect("unknown", "cost", 2n, { classificationKey: "Aluguel" }),
    effect("outside", "daily", 100n, { held: true, yardId: "yard-b" }),
  ], policy);
  assert.equal(result.status, "classification_pending");
  assert.deepEqual(result.held, { count: 3, amount: "0.37" });
  assert.equal(result.totals.netResult, "0.00");
});

test("T-A05 compara fechamento informado ao centavo e preserva a pendência", () => {
  const flows = [effect("daily", "daily", 10n)];
  assert.equal(buildFinancialResult(scope, flows, policy, 10n).status, "complete");
  assert.equal(buildFinancialResult(scope, flows, policy, 11n).status, "close_mismatch");
  assert.deepEqual(buildFinancialResult(scope, flows, policy, 11n).close, {
    status: "closed", expectedNet: "0.11", reportNet: "0.10", difference: "-0.01", matches: false,
  });
  assert.equal(buildFinancialResult(scope, [...flows, effect("pending", "daily", 1n, { held: true })], policy, 10n).status, "classification_pending");
});
