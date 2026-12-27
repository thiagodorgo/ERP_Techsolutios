import test from "node:test";
import assert from "node:assert/strict";
import { billingChargeFixture, billingProcessFixture } from "./helpers/billing-facts.js";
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

test("T-04b-06: serviços selecionam UUID e somam apenas a alocação recebida", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  const selectedId = "145f9842-a039-4b25-8715-f94501f2bb89";
  const neighborId = "145f9842-a039-4b25-8715-f94501f2bb88";
  const absentId = "145f9842-a039-4b25-8715-f94501f2bb87";
  const requests: string[] = [];
  const allocations = [
    { processId: "p", serviceId: selectedId, amount: "15.00" },
    { processId: "q", serviceId: selectedId, amount: "11.00" },
    { processId: "p", serviceId: neighborId, amount: "30.00" },
  ];
  const tx = {
    $executeRaw: async () => 1,
    impoundManualSettlement: {
      async findMany(args: { where: { tenant_id: string; process: { yard_id: unknown } }; select: { lines: { where: { charge: { service_catalog_id: string } } } } }) {
        assert.equal(args.where.tenant_id, "org");
        assert.deepEqual(args.where.process.yard_id, { in: ["y"] });
        const serviceId = args.select.lines.where.charge.service_catalog_id;
        requests.push(serviceId);
        return allocations.filter((allocation) => allocation.serviceId === serviceId).map((allocation) => ({
          process_id: allocation.processId,
          amount: { toFixed: () => "35.00" },
          paid_at: new Date("2026-01-05T12:00:00Z"),
          receipt_snapshot: { currency: "BRL" },
          reversal: null,
          process: billingProcessFixture("y", null, allocation.processId === "p" ? 1 : 0),
          lines: [{ amount: { toFixed: () => allocation.amount }, charge: billingChargeFixture("35.00") }],
        }));
      },
    },
  };
  const client = { $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) };
  const scope = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set(["y"]), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const source = new PrismaBillingSource(client as never);
  const query = (serviceCatalogId: string) => ({ view: "services" as const, from: "2026-01-01", to: "2026-01-31", serviceCatalogId });
  const result = await source.list("org", scope, query(selectedId));
  const empty = await source.list("org", scope, query(absentId));
  assert.deepEqual(requests, [selectedId, absentId]);
  assert.deepEqual(result.map(({ processId, amount }) => [processId, amount]), [["p", "15.00"], ["q", "11.00"]]);
  assert.deepEqual(result.map((row) => row.adjusted), [true, false]);
  assert.deepEqual(empty, []);
});

test("T-04b-08: diária e serviço usam o mesmo total e ordem na página e no CSV", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const service = new BillingReportService({
    async list() {
      return [
        { processId: "p", yardId: "y", amount: "10.00", currency: "BRL" },
        { processId: "q", yardId: "y", amount: "20.00", currency: "BRL" },
      ];
    },
    async listMonthlySeries() { return []; },
    async recordExport() {},
  }, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "y" }]; } });
  const actor = { tenantId: "org", userId: "u" };
  for (const input of [
    { view: "monthly_dailies", competence: "2026-02" },
    { view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "145f9842-a039-4b25-8715-f94501f2bb89" },
  ]) {
    const query = parseBillingReportQuery(input);
    const report = await service.list(actor, query);
    const exported = await service.requestExport(actor, query, "csv");
    assert.equal(exported.status, 200);
    assert.ok(exported.file);
    const csvLines = exported.file.body.toString("utf8").trim().split("\r\n");
    assert.deepEqual(csvLines.slice(1, -1).map((line) => line.split(",")[0]), report.items.map((item) => `"${item.processId}"`));
    assert.equal(report.totals.total, "30.00");
    assert.ok(csvLines.at(-1)?.endsWith(`"${report.totals.total}"`));
  }
});
