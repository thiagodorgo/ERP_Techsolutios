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
  const deniedExport = await fetch(base + "/export" + query + "&format=csv", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read,screen:reports.billing" } });
  assert.equal(deniedExport.status, 403);
  const permissions = "reports:read,reports:money:read,reports:export";
  const withoutScreen = { headers: { ...headers, "x-permissions": permissions } };
  await Promise.all(([
    ["consulta", base + query],
    ["exportação", base + "/export" + query + "&format=csv"],
    ["download", base + "/exports/00000000-0000-4000-8000-000000000001"],
  ] satisfies readonly [string, string][]).map(async ([operation, url]) => {
    const response = await fetch(url, withoutScreen);
    assert.equal(response.status, 403, operation);
    assert.equal((await response.json()).error.reason, "screen_permission_required", operation);
  }));
  const invalid = await fetch(base + "?view=invalid", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read,screen:reports.billing" } });
  assert.equal(invalid.status, 400);
  const unavailable = await fetch(base + query, { headers: { ...headers, "x-permissions": "reports:read,reports:money:read,screen:reports.billing" } });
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
    "x-permissions": "reports:read,reports:money:read,reports:export,screen:reports.billing",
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
  const actor = { tenantId: "tenant", userId: "user", roles: ["manager"] }; // B-LEG-M13-04: o download revalida o papel pela visão do job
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

test("T-FAT-PERFIS G-01: papéis, organizações e pátios em todas as visões do Faturamento", async (t) => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { ExportJobStore } = await import("../src/modules/reports/report.export-jobs.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const orgA = "11111111-1111-4111-8111-111111111111";
  const orgB = "22222222-2222-4222-8222-222222222222";
  const user = "33333333-3333-4333-8333-333333333333";
  const yardA = "44444444-4444-4444-8444-444444444444";
  const yardB = "55555555-5555-4555-8555-555555555555";
  const otherYard = "66666666-6666-4666-8666-666666666666";
  const allowed = ["tenant_admin", "manager", "finance", "auditor"];
  const yards = new Map([[orgA, yardA], [orgB, yardB]]);
  const jobs = new ExportJobStore();
  const tasks: (() => Promise<void>)[] = [];
  const service = new BillingReportService({
    async list(tenant) {
      return [
        { processId: tenant === orgA ? "veiculo-alfa" : "veiculo-beta", yardId: yards.get(tenant)!, amount: "10.00", currency: "BRL" },
        { processId: "veiculo-fora-do-patio", yardId: otherYard, amount: "99.00", currency: "BRL" },
      ];
    },
    async listMonthlySeries() { return []; },
    async recordExport() {},
  }, {
    async listByUserForTenant(_user, tenant) { return [{ scope_type: "YARD", yard_id: yards.get(tenant)! }]; },
  }, jobs, { schedule(task) { tasks.push(task); } }, 0);
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveBillingReportService: async () => service,
  });
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/billing`;
  const headers = (tenant: string, role: string) => ({
    "x-tenant-id": tenant, "x-user-id": user, "x-role": role,
    "x-permissions": "reports:read,reports:money:read,reports:export,screen:reports.billing",
  });
  const reasonOf = async (response: Response) =>
    ((await response.json()) as { error?: { reason?: string } }).error?.reason;
  const period = "&from=2026-01-01&to=2026-01-31";
  const queries = {
    vehicles: `?view=vehicles${period}`,
    services: `?view=services${period}&service_catalog_id=77777777-7777-4777-8777-777777777777`,
    monthly_dailies: "?view=monthly_dailies&competence=2026-01",
  };

  for (const [view, query] of Object.entries(queries)) {
    await t.test(view, async () => {
      for (const [tenant, marker, otherMarker] of [[orgA, "veiculo-alfa", "veiculo-beta"], [orgB, "veiculo-beta", "veiculo-alfa"]]) {
        for (const role of Object.keys(ROLE_PERMISSIONS)) {
          const label = `${view} ${tenant} ${role}`;
          const options = { headers: headers(tenant, role) };
          const listed = await fetch(base + query, options);
          const exported = await fetch(base + "/export" + query + "&format=csv", options);
          assert.equal(listed.status, allowed.includes(role) ? 200 : 403, `consulta ${label}`);
          assert.equal(exported.status, allowed.includes(role) && role !== "auditor" ? 202 : 403, `pedido ${label}`);

          if (role === "super_admin" || role === "platform_admin") {
            assert.equal(await reasonOf(listed), "role_required", `consulta ${label}`);
            assert.equal(await reasonOf(exported), "role_required", `pedido ${label}`);
          }
          if (role === "auditor") assert.equal(await reasonOf(exported), "permission_required", label);
          if (listed.status === 200) {
            const { data } = await listed.json();
            assert.equal(data.totals.total, "10.00", label);
            assert.ok(JSON.stringify(data.items).includes(marker), label);
            assert.ok(!JSON.stringify(data.items).includes(otherMarker), label);
          }
          if (exported.status === 202) {
            const { data } = await exported.json();
            for (const task of tasks.splice(0)) await task();
            const download = `${base}/exports/${data.export_job_id}`;
            const file = await fetch(download, options);
            assert.equal(file.status, 200, label);
            const csv = await file.text();
            assert.ok(csv.includes(marker), label);
            assert.ok(!csv.includes(otherMarker) && !csv.includes("veiculo-fora-do-patio"), label);
            const retiredRole = await fetch(download, { headers: headers(tenant, "super_admin") });
            assert.equal(retiredRole.status, 403, `download ${label}`);
            assert.equal(await reasonOf(retiredRole), "role_required", label);
          }
        }
        const options = { headers: headers(tenant, "manager") };
        const excluded = `${query}&yard_id=${otherYard}`;
        const list = await fetch(base + excluded, options);
        const exportFile = await fetch(base + "/export" + excluded + "&format=csv", options);
        assert.equal(list.status, 404);
        assert.equal(await reasonOf(list), "scope_not_found");
        assert.equal(exportFile.status, 404);
        assert.equal(await reasonOf(exportFile), "scope_not_found");
      }
    });
  }

  const missingView = jobs.enqueue(orgA, user, "billing", JSON.stringify([[yardA], []]));
  const missing = await fetch(`${base}/exports/${missingView}`, { headers: headers(orgA, "manager") });
  assert.equal(missing.status, 404, "job sem visão");
  assert.equal(await reasonOf(missing), "export_not_found");
});
