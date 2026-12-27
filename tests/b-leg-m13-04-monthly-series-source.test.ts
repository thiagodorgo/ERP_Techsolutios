import test from "node:test";
import assert from "node:assert/strict";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";

test("série consulta doze meses em lote com organização e pátio restrito", async () => {
  const captured: any[] = [];
  const money = (s: string) => ({ toFixed: () => s });
  const tx = { $executeRaw: async () => 1, processCharge: { findMany: async (args: any) => { captured.push(args); return [
    { id: "d", process_id: "p", kind: "DAILY", ref_date: new Date("2026-02-01T00:00:00Z"), total_amount: money("10.00"), currency: "BRL", adjustment_of_charge_id: null },
    { id: "a", process_id: "p", kind: "ADJUSTMENT", ref_date: new Date("2026-02-02T00:00:00Z"), total_amount: money("-2.00"), currency: "BRL", adjustment_of_charge_id: "d" },
    { id: "d2", process_id: "p", kind: "DAILY", ref_date: new Date("2025-03-01T00:00:00Z"), total_amount: money("3.00"), currency: "BRL", adjustment_of_charge_id: null },
  ]; } } };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) };
  const scope = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set(["y"]), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const source = new PrismaBillingSource(client as never);
  const series = await source.listMonthlySeries("org", scope, { view: "monthly_dailies", from: "2026-02-01", to: "2026-02-28", competence: "2026-02" });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].where.tenant_id, "org");
  assert.deepEqual(captured[0].where.process.yard_id, { in: ["y"] });
  assert.equal(captured[0].where.ref_date.gte.toISOString(), "2025-03-01T00:00:00.000Z");
  assert.equal(series.length, 12);
  assert.deepEqual(series[0], { competence: "2025-03", total: "3.00", currency: "BRL" });
  assert.deepEqual(series[10], { competence: "2026-01", total: "0.00", currency: null });
  assert.deepEqual(series[11], { competence: "2026-02", total: "8.00", currency: "BRL" });
});

test("ajuste usa diária original fora da janela sem somar a diária novamente", async () => {
  let calls = 0;
  const money = (s: string) => ({ toFixed: () => s });
  const tx = { $executeRaw: async () => 1, processCharge: { findMany: async () => {
    calls++;
    return calls === 1
      ? [{ id: "a", process_id: "p", kind: "ADJUSTMENT", ref_date: new Date("2026-02-01T00:00:00Z"), total_amount: money("-2.00"), currency: "BRL", adjustment_of_charge_id: "original" }]
      : [{ id: "original", process_id: "p", kind: "DAILY", ref_date: new Date("2025-01-01T00:00:00Z"), total_amount: money("10.00"), currency: "BRL", adjustment_of_charge_id: null }];
  } } };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const series = await new PrismaBillingSource(client as never).listMonthlySeries("org", scope, { view: "monthly_dailies", competence: "2026-02", from: "2026-02-01", to: "2026-02-28" });
  assert.equal(calls, 2);
  assert.equal(series[11].total, "-2.00");
  assert.equal(series[0].total, "0.00");
});
