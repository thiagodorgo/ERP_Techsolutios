// d15margfix · CA-5 (permissão): o /me entrega só os pátios do alcance de quem pede, e quem não vê valores não recebe
// os campos de dinheiro. Unidade (sem banco) das duas guardas puras que a rota aplica.

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildVehicleMarginReport,
  redactVehicleMarginReportValues,
  restrictVehicleMarginReportToYards,
  type VehicleMarginReportRate,
  type VehicleMarginSettlementRow,
} from "../src/modules/impound-payments/vehicle-margin-report.service.js";

const rate: VehicleMarginReportRate = { rateId: "rate-a", version: 3, ratePercent: "2.500000" };

function settlement(monthDay: string, yardId: string, amountCents: number): VehicleMarginSettlementRow {
  return { paidAt: new Date(`${monthDay}T12:00:00Z`), amountCents, yardId, paymentMethod: "cash" };
}

const report = buildVehicleMarginReport([
  settlement("2026-01-05", "yard-a", 10000),
  settlement("2026-01-10", "yard-b", 5000),
  settlement("2026-01-12", "yard-a", 2000),
], () => rate);

test("T-GFIMPROV-STRIPE · consolida margem líquida, recebida e em análise no recorte", () => {
  const direct = (yardId: string, state: "received" | "reconciling" | "disputed") => ({
    receiptRef: yardId + state, month: "2026-01", yardId, yardName: yardId,
    serviceCents: 10000, processingFeeCents: 100, ratePercent: "2.500000",
    originalMarginCents: 250, adjustmentCents: -50, receivedMarginCents: state === "received" ? 200 : 0, state,
  });
  const scoped = restrictVehicleMarginReportToYards({ ...report, directRows: [
    direct("yard-a", "received"), direct("yard-a", "reconciling"),
    direct("yard-a", "disputed"), direct("yard-b", "received"),
  ] }, new Set(["yard-a"]));
  assert.deepEqual(scoped.directScopeTotals?.find(row => row.month === null && row.yardId === null), {
    month: null, yardId: null, originalMarginCents: 750, netMarginCents: 600,
    receivedMarginCents: 200, pendingMarginCents: 200, disputedMarginCents: 200,
  });
  assert.ok(!("directScopeTotals" in redactVehicleMarginReportValues(scoped)));
});

test("CA-5 · recorte de pátio restringe linhas e totais ao alcance", () => {
  const restricted = restrictVehicleMarginReportToYards(report, new Set(["yard-a"]));
  assert.deepEqual(restricted.rows.map((r) => r.yardId), ["yard-a"]);
  assert.equal(restricted.totalCount, 2);
  assert.equal(restricted.totalReceivedCents, 12_000);
  assert.equal(restricted.totalEstimatedMarginCents, 300); // 2,5% de 10000 = 250 + 2,5% de 2000 = 50
  assert.deepEqual(restricted.scopeTotals, [
    { month: null, yardId: null, receivedCents: 12000, estimatedMarginCents: 300 },
    { month: "2026-01", yardId: null, receivedCents: 12000, estimatedMarginCents: 300 },
    { month: null, yardId: "yard-a", receivedCents: 12000, estimatedMarginCents: 300 },
    { month: "2026-01", yardId: "yard-a", receivedCents: 12000, estimatedMarginCents: 300 },
  ]);

  const none = restrictVehicleMarginReportToYards(report, new Set(["yard-x"]));
  assert.deepEqual(none.rows, []);
  assert.equal(none.totalCount, 0);
  assert.equal(none.totalReceivedCents, 0);
  assert.equal(none.totalEstimatedMarginCents, 0); // recorte vazio: soma de nada é zero, coerente com buildVehicleMarginReport
});

test("CA-5 · linha sem pátio não vaza no recorte restrito", () => {
  const withNullYard = buildVehicleMarginReport([
    settlement("2026-01-05", "yard-a", 10000),
    { paidAt: new Date("2026-01-06T12:00:00Z"), amountCents: 5000, yardId: null, paymentMethod: "cash" },
  ], () => rate);
  const restricted = restrictVehicleMarginReportToYards(withNullYard, new Set(["yard-a"]));
  assert.deepEqual(restricted.rows.map((r) => r.yardId), ["yard-a"]);
  assert.equal(restricted.totalCount, 1);
});

test("CA-5 · quem não vê valores não recebe os campos de dinheiro", () => {
  const redacted = redactVehicleMarginReportValues(report);
  assert.deepEqual(redacted, {
    totalCount: 3,
    rows: [
      { month: "2026-01", yardId: "yard-a", count: 2, charged: false },
      { month: "2026-01", yardId: "yard-b", count: 1, charged: false },
    ],
  });
  for (const row of redacted.rows) {
    assert.ok(!("receivedCents" in row), "sem receivedCents para quem não vê valores");
    assert.ok(!("estimatedMarginCents" in row), "sem estimatedMarginCents para quem não vê valores");
  }
});