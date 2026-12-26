import test from "node:test";
import assert from "node:assert/strict";
import { billingChargeFixture, billingProcessFixture } from "./helpers/billing-facts.js";
import { projectMonthlyDailies } from "../src/modules/reports/billing/billing-monthly.js";

test("competência seleciona dez diárias e ajuste de diária pela referência corrigida", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, kind: "DAILY", refDate: `2026-02-${String(i + 1).padStart(2, "0")}`, processId: "p", amount: "10.00", currency: "BRL", adjustmentOf: null }));
  const result = projectMonthlyDailies([...rows, { id: "a", kind: "ADJUSTMENT", refDate: "2026-02-28", processId: "p", amount: "-2.00", currency: "BRL", adjustmentOf: "d0" }, { id: "outside", kind: "DAILY", refDate: "2026-03-01", processId: "p", amount: "10.00", currency: "BRL", adjustmentOf: null }], "2026-02");
  assert.equal(result.days, 10);
  assert.equal(result.totals.total, "98.00");
  assert.deepEqual(result.items.map((item) => item.id), [...rows.map((row) => row.id), "a"]);
});

test("fonte mensal consulta fatos pela data de referência e inclui ajuste da diária", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  let predicate: any;
  const tx = { $executeRaw: async () => 1, processCharge: { findMany: async (args: any) => {
    predicate = args.where;
    return [
      { ...billingChargeFixture("10.00"), id: "d", kind: "DAILY", ref_date: new Date("2026-02-03T00:00:00Z"), process_id: "p", total_amount: { toFixed: () => "10.00" }, currency: "BRL", adjustment_of_charge_id: null, process: billingProcessFixture("y", null, 1) },
      { ...billingChargeFixture("0.00"), id: "a", kind: "ADJUSTMENT", ref_date: new Date("2026-02-04T00:00:00Z"), process_id: "p", total_amount: { toFixed: () => "-2.00" }, currency: "BRL", adjustment_of_charge_id: "d", process: billingProcessFixture("y", null, 1) },
    ];
  } } };
  const client = { $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const rows = await new PrismaBillingSource(client as never).list("org", scope, { view: "monthly_dailies", competence: "2026-02", from: "2026-02-01", to: "2026-02-28" });
  assert.equal(predicate.tenant_id, "org");
  assert.equal(predicate.ref_date.gte.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.deepEqual(rows.map((row) => row.amount), ["10.00", "-2.00"]);
  assert.deepEqual(rows.map((row) => [row.date, row.days]), [["2026-02-03", 1], ["2026-02-04", 0]]);
});
