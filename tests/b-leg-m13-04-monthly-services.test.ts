import test from "node:test";
import assert from "node:assert/strict";
import { parseBillingReportQuery } from "../src/modules/reports/billing/billing.validators.js";

test("diárias mensais exigem competência válida e derivam a janela civil", () => {
  assert.deepEqual(parseBillingReportQuery({ view: "monthly_dailies", competence: "2024-02" }), { view: "monthly_dailies", competence: "2024-02", from: "2024-02-01", to: "2024-02-29" });
  assert.throws(() => parseBillingReportQuery({ view: "monthly_dailies", competence: "2024-13" }), /INVALID_BILLING_QUERY/);
});

test("serviços exigem UUID do catálogo e janela válida", () => {
  const id = "145f9842-a039-4b25-8715-f94501f2bb89";
  const result = parseBillingReportQuery({ view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: id });
  assert.equal(result.view, "services");
  assert.equal((result as { serviceCatalogId?: string }).serviceCatalogId, id);
  assert.throws(() => parseBillingReportQuery({ view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "bad" }), /INVALID_BILLING_QUERY/);
});

test("serviços selecionam UUID e somam apenas a alocação recebida", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  let captured: any;
  const tx = { $executeRaw: async () => 1, impoundManualSettlement: { findMany: async (args: unknown) => { captured = args; return [{ process_id: "p", amount: { toFixed: () => "30.00" }, paid_at: new Date("2026-01-05T12:00:00Z"), receipt_snapshot: { currency: "BRL" }, reversal: null, process: { yard_id: "y" }, lines: [{ amount: { toFixed: () => "15.00" } }] }]; } } };
  const client = { $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) };
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const id = "145f9842-a039-4b25-8715-f94501f2bb89";
  const result = await new PrismaBillingSource(client as never).list("org", scope, { view: "services", from: "2026-01-01", to: "2026-01-31", serviceCatalogId: id } as never);
  assert.equal(captured.select.lines?.where.charge.service_catalog_id, id);
  assert.equal(result[0].amount, "15.00");
});
