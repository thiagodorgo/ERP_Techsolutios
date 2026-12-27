import test from "node:test";
import assert from "node:assert/strict";
import { billingChargeFixture, billingProcessFixture } from "./helpers/billing-facts.js";
import { projectBillingPaymentEvents } from "../src/modules/reports/billing/billing-payment.js";

test("recebimentos e estornos entram nas respectivas datas, com sinal", () => {
  const settlements = [{ processId: "p", yardId: "y", amount: "40.00", currency: "BRL", paidAt: new Date("2026-01-05T15:00:00Z"), reversalAt: new Date("2026-02-03T15:00:00Z") }];
  assert.deepEqual(projectBillingPaymentEvents(settlements, new Date("2026-01-01T03:00:00Z"), new Date("2026-02-01T03:00:00Z")), [{ processId: "p", yardId: "y", amount: "40.00", currency: "BRL" }]);
  assert.deepEqual(projectBillingPaymentEvents(settlements, new Date("2026-02-01T03:00:00Z"), new Date("2026-03-01T03:00:00Z")), [{ processId: "p", yardId: "y", amount: "-40.00", currency: "BRL" }]);
});

test("fonte usa os atos de recebimento e estorno na janela de pagamento", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  const tx = {
    $executeRaw: async () => 1,
    processCharge: { findMany: async () => [] },
    impoundManualSettlement: { findMany: async () => [{ process_id: "p", amount: { toFixed: () => "40.00" }, receipt_snapshot: { currency: "BRL" }, paid_at: new Date("2026-01-05T15:00:00Z"), reversal: { occurred_at: new Date("2026-02-03T15:00:00Z") }, process: billingProcessFixture("y", null, 0, 1), lines: [{ amount: { toFixed: () => "40.00" }, charge: billingChargeFixture("40.00", "NF-42") }] }] },
  };
  const client = { $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const rows = await new PrismaBillingSource(client as never).list("org", scope, { view: "vehicles", from: "2026-02-01", to: "2026-02-28", orderBy: "payment" });
  assert.deepEqual(rows.map(({ processId, yardId, amount, currency }) => ({ processId, yardId, amount, currency })), [{ processId: "p", yardId: "y", amount: "-40.00", currency: "BRL" }]);
  assert.equal(rows[0].adjusted, true);
  assert.deepEqual(rows.map(({ date, paymentDate, eventKind, publicDfeReference }) => ({ date, paymentDate, eventKind, publicDfeReference })), [
    { date: "2026-02-03", paymentDate: "2026-01-05", eventKind: "reversal", publicDfeReference: ["NF-42"] },
  ]);
});

test("projeção preserva a moeda do recibo e não inventa BRL", () => {
  const rows = projectBillingPaymentEvents([{ processId: "p", yardId: "y", amount: "4.00", currency: "USD", paidAt: new Date("2026-01-05T15:00:00Z"), reversalAt: null } as never], new Date("2026-01-01T03:00:00Z"), new Date("2026-02-01T03:00:00Z"));
  assert.equal(rows[0].currency, "USD");
});

test("T-N9-exportação: o estorno do crédito inverte o sinal uma vez", () => {
  const paidAt = new Date("2026-01-05T15:00:00Z");
  const reversalAt = new Date("2026-01-06T15:00:00Z");
  const settlements = [{ processId: "p", yardId: "y", amount: "-10.01", currency: "BRL", paidAt, reversalAt }];
  const rows = projectBillingPaymentEvents(settlements, paidAt, new Date("2026-01-07T15:00:00Z"));
  assert.deepEqual(rows.map((row) => row.amount), ["-10.01", "10.01"]);
});
