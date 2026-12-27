import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("faturamento exige leitura e dinheiro; exportação exige export", async (t) => {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/billing`;
  const headers = { "x-tenant-id": "11111111-1111-4111-8111-111111111111", "x-user-id": "33333333-3333-4333-8333-333333333333", "x-role": "manager" };
  const query = "?view=vehicles&from=2026-01-01&to=2026-01-31";
  const denied = await fetch(base + query, { headers: { ...headers, "x-permissions": "reports:read" } });
  assert.equal(denied.status, 403);
  const deniedExport = await fetch(base + "/export" + query + "&format=csv", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(deniedExport.status, 403);
  const invalid = await fetch(base + "?view=invalid", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(invalid.status, 400);
  const unavailable = await fetch(base + query, { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(unavailable.status, 503);
});

test("T-04a-01/07/14: HTTP serve a página e exporta a mesma seleção com auditoria", async (t) => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const audit: unknown[] = [];
  const service = new BillingReportService({
    async list() {
      return [
        { processId: "processo-1", yardId: "patio-1", amount: "12.00", currency: "BRL" },
        { processId: "processo-2", yardId: "patio-1", amount: "-3.00", currency: "BRL" },
      ];
    },
    async recordExport(_tenant, _user, metadata) { audit.push(metadata); },
  }, { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveBillingReportService: async () => service,
  });
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/billing`;
  const headers = {
    "x-tenant-id": "11111111-1111-4111-8111-111111111111",
    "x-user-id": "33333333-3333-4333-8333-333333333333",
    "x-role": "manager",
    "x-permissions": "reports:read,reports:money:read,reports:export",
  };
  const query = "?view=vehicles&from=2026-01-01&to=2026-01-31";
  const listed = await fetch(base + query + "&limit=1", { headers });
  assert.equal(listed.status, 200);
  const { data } = await listed.json();
  assert.equal(data.items.length, 1);
  assert.equal(data.total, 2);
  assert.equal(data.totals.total, "9.00");
  const exported = await fetch(base + "/export" + query + "&format=csv&limit=1", { headers });
  assert.equal(exported.status, 200);
  const csv = await exported.text();
  assert.ok(csv.indexOf("processo-1") < csv.indexOf("processo-2"));
  assert.match(csv, /9\.00/);
  assert.deepEqual(audit, [{
    report: "billing", view: "vehicles", from: "2026-01-01", to: "2026-01-31", format: "csv", record_count: 2,
  }]);
});

test("T-04a-07: exportação acima do limite aguarda auditoria e revalida o escopo no download", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  let yardId = "p1";
  let run: (() => Promise<void>) | undefined;
  const audit: unknown[] = [];
  const actor = { tenantId: "tenant", userId: "user" };
  const service = new BillingReportService({
    async list() { return [{ processId: "v", yardId: "p1", amount: "10.00", currency: "BRL" }]; },
    async recordExport(_tenant, _user, metadata) { audit.push(metadata); },
  }, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; } }, undefined, {
    schedule(task) { run = task; },
  }, 0);
  const job = await service.requestExport(actor, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" }, "xlsx");
  assert.equal(job.status, 202);
  assert.ok(job.jobId);
  assert.deepEqual(await service.getExport(actor, job.jobId), { status: 202, jobId: job.jobId });
  assert.ok(run);
  await run();
  assert.equal(audit.length, 1);
  const ready = await service.getExport(actor, job.jobId);
  assert.equal(ready.status, 200);
  assert.equal(ready.file?.rowCount, 1);
  yardId = "p2";
  await assert.rejects(service.getExport(actor, job.jobId), { statusCode: 404, code: "REPORT_EXPORT_NOT_FOUND" });
});
