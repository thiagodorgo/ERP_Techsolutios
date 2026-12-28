import test from "node:test";
import assert from "node:assert/strict";
import { BillingReportService } from "../src/modules/reports/billing/billing.service.js";

test("serviço devolve série autorizada e total completo antes da paginação", async () => {
  const actor = { tenantId: "org", userId: "u", roles: ["finance"] };
  const calls: unknown[] = [];
  const source = { async list(tenant: string, scope: any, query: any) { calls.push([tenant, [...scope.yardIds], query.view]); return [{ processId: "a", yardId: "y", amount: "10.00", currency: "BRL" }, { processId: "b", yardId: "y", amount: "5.00", currency: "BRL" }]; }, async listMonthlySeries(tenant: string, scope: any, query: any) { calls.push([tenant, [...scope.yardIds], query.view]); return Array.from({ length: 12 }, (_, i) => ({ competence: `bucket-${i}`, total: "0.00" })); } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "y" }]; } };
  const query = { view: "monthly_dailies" as const, competence: "2026-02", from: "2026-02-01", to: "2026-02-28" };
  const result = await new BillingReportService(source, scopes).list(actor, query, { limit: 1, offset: 0 });
  assert.equal(result.items.length, 1);
  assert.equal(result.totals.total, "15.00");
  assert.equal(result.series12Months.length, 12);
  assert.deepEqual(calls, [["org", ["y"], "monthly_dailies"], ["org", ["y"], "monthly_dailies"]]);
});
