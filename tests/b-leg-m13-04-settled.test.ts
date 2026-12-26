import test from "node:test";
import assert from "node:assert/strict";
import { billingChargeFixture, billingProcessFixture } from "./helpers/billing-facts.js";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";

test("quitado exige dívida zerada por recebimentos vigentes e estorno reabre", async () => {
  const amount = (s: string) => ({ toFixed: () => s });
  const settlements = [
    { process_id: "partial", amount: amount("50.00"), paid_at: new Date("2026-01-05T12:00:00Z"), receipt_snapshot: { currency: "BRL" }, reversal: null, process: { yard_id: "y" } },
    { process_id: "paid", amount: amount("100.00"), paid_at: new Date("2026-01-05T12:00:00Z"), receipt_snapshot: { currency: "BRL" }, reversal: null, process: { yard_id: "y" } },
    { process_id: "reversed", amount: amount("100.00"), paid_at: new Date("2026-01-05T12:00:00Z"), receipt_snapshot: { currency: "BRL" }, reversal: { occurred_at: new Date("2026-01-06T12:00:00Z") }, process: { yard_id: "y" } },
  ];
  const tx = { $executeRaw: async () => 1, impoundManualSettlement: { findMany: async () => settlements.map((row) => ({ ...row, process: billingProcessFixture("y"), lines: [{ amount: row.amount, charge: billingChargeFixture(row.amount.toFixed()) }] })) }, processCharge: { findMany: async () => ["partial", "paid", "reversed"].map((process_id) => ({ process_id, total_amount: amount("100.00"), currency: "BRL" })) } };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const rows = await new PrismaBillingSource(client as never).list("org", scope, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", situation: "settled" });
  assert.deepEqual(rows.map((r) => r.processId), ["paid"]);
});

test("quitado também filtra o recorte pela data de entrada", async () => {
  const amount = (value: string) => ({ toFixed: () => value });
  const receipt = {
    process_id: "paid", amount: amount("100.00"), receipt_snapshot: { currency: "BRL" }, reversal: null,
  };
  const entered_at = new Date("2026-01-05T12:00:00Z");
  const charge = (process_id: string) => ({
    id: process_id, process_id, total_amount: amount("100.00"), currency: "BRL",
    process: billingProcessFixture("y", entered_at), ...billingChargeFixture("100.00"),
  });
  const tx = {
    $executeRaw: async () => 1,
    impoundManualSettlement: { findMany: async () => [receipt] },
    processCharge: { findMany: async () => [charge("open"), charge("paid")] },
  };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const rows = await new PrismaBillingSource(client as never).list("org", scope, {
    view: "vehicles", from: "2026-01-01", to: "2026-01-31", situation: "settled", orderBy: "entry",
  });
  assert.deepEqual(rows.map((row) => row.processId), ["paid"]);
});
