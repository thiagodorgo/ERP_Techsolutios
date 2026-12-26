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
