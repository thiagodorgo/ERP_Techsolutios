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

// B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE) — o relatório de Faturamento (view=vehicles) é visto por
// administrador da organização, gestor, financeiro e auditor, os mesmos quatro do Estoque em custódia
// (tests/b-leg-m13-03-f2-screen-access.test.ts). O portão de papel é ADICIONAL às permissões vigentes
// (reports:read, reports:money:read, reports:export) e vale na lista, no pedido de exportação e no download
// — no download pela visão persistida no job, jamais por parâmetro do pedido. As outras visões conservam a
// política existente.
test("T-FAT-PERFIS: Faturamento é dos quatro perfis na lista, no pedido e no download; demais canônicos ficam fora", async (t) => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { ExportJobStore } = await import("../src/modules/reports/report.export-jobs.js");
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const TENANT = "11111111-1111-4111-8111-111111111111";
  const USER = "33333333-3333-4333-8333-333333333333";
  const WHO = ["tenant_admin", "manager", "finance", "auditor"];
  const jobs = new ExportJobStore();
  const tasks: (() => Promise<void>)[] = [];
  const service = new BillingReportService({
    async list() { return [{ processId: "p1", yardId: "y1", amount: "10.00", currency: "BRL" }]; },
    async listMonthlySeries() { return []; },
    async recordExport() {},
  }, { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } }, jobs, {
    schedule(task) { tasks.push(task); },
  }, 0); // limite síncrono 0: todo pedido de exportação enfileira job (202) e o download fica testável
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveBillingReportService: async () => service,
  });
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/billing`;
  // Permissões válidas no cenário: o contexto efetivo é a interseção do catálogo do papel com o cabeçalho.
  const headers = (role: string) => ({ "x-tenant-id": TENANT, "x-user-id": USER, "x-role": role, "x-permissions": "reports:read,reports:money:read,reports:export" });
  const vehicles = "?view=vehicles&from=2026-01-01&to=2026-01-31";
  const reasonOf = async (response: Awaited<ReturnType<typeof fetch>>) =>
    ((await response.json()) as { error?: { reason?: string } }).error?.reason;

  // Controle positivo: os quatro perfis veem a lista.
  for (const role of WHO) {
    assert.equal((await fetch(base + vehicles, { headers: headers(role) })).status, 200, `lista ${role}`);
  }
  // Pedido de exportação: passa quem tem papel E reports:export no catálogo.
  for (const role of WHO.filter((candidate) => candidate !== "auditor")) {
    assert.equal((await fetch(base + "/export" + vehicles + "&format=csv", { headers: headers(role) })).status, 202, `pedido ${role}`);
  }
  // O auditor não tem reports:export no catálogo (medido): o portão preexistente continua valendo para ele.
  const auditorExport = await fetch(base + "/export" + vehicles + "&format=csv", { headers: headers("auditor") });
  assert.equal(auditorExport.status, 403, "pedido auditor");
  assert.equal(await reasonOf(auditorExport), "permission_required", "reports:export segue exigido no pedido");

  // Demais perfis canônicos: 403 na lista e no pedido de Faturamento.
  for (const role of Object.keys(ROLE_PERMISSIONS).filter((candidate) => !WHO.includes(candidate))) {
    assert.equal((await fetch(base + vehicles, { headers: headers(role) })).status, 403, `lista ${role}`);
    assert.equal((await fetch(base + "/export" + vehicles + "&format=csv", { headers: headers(role) })).status, 403, `pedido ${role}`);
  }
  // super_admin e platform_admin têm as três permissões e ainda assim ficam fora: o 403 deles é de PAPEL.
  for (const role of ["super_admin", "platform_admin"]) {
    const response = await fetch(base + vehicles, { headers: headers(role) });
    assert.equal(response.status, 403, role);
    assert.equal(await reasonOf(response), "role_required", role);
  }

  // Download de Faturamento: o autor baixa; perfil fora dos quatro não, mesmo com todas as permissões e
  // mesmo pedindo a visão vizinha no parâmetro — vale a visão persistida no job.
  const requested = await fetch(base + "/export" + vehicles + "&format=csv", { headers: headers("manager") });
  assert.equal(requested.status, 202);
  const jobId = String(((await requested.json()) as { data: { export_job_id: string } }).data.export_job_id);
  for (const task of tasks.splice(0)) await task();
  const downloaded = await fetch(`${base}/exports/${jobId}`, { headers: headers("manager") });
  assert.equal(downloaded.status, 200, "download do autor");
  assert.match(await downloaded.text(), /p1/);
  const outsider = await fetch(`${base}/exports/${jobId}?view=monthly_dailies`, { headers: headers("super_admin") });
  assert.equal(outsider.status, 403, "download por perfil fora dos quatro");
  assert.equal(await reasonOf(outsider), "role_required", "o parâmetro do download não troca a visão do job");

  // Job de faturamento sem visão gravada: o 404 uniforme da exportação, para o autor regenerá-lo.
  const viewless = jobs.enqueue(TENANT, USER, "billing", "organization");
  const missing = await fetch(`${base}/exports/${viewless}`, { headers: headers("manager") });
  assert.equal(missing.status, 404, "job sem visão");
  assert.equal(await reasonOf(missing), "export_not_found", "job sem visão");

  // Visão vizinha (diárias): conserva a política vigente — quem tem as permissões acessa, sem portão de papel.
  const monthly = "?view=monthly_dailies&competence=2026-01";
  assert.equal((await fetch(base + monthly, { headers: headers("super_admin") })).status, 200, "lista de diárias");
  const monthlyExport = await fetch(base + "/export" + monthly + "&format=csv", { headers: headers("super_admin") });
  assert.equal(monthlyExport.status, 202, "pedido de diárias");
  const monthlyJobId = String(((await monthlyExport.json()) as { data: { export_job_id: string } }).data.export_job_id);
  for (const task of tasks.splice(0)) await task();
  const monthlyDownload = await fetch(`${base}/exports/${monthlyJobId}`, { headers: headers("super_admin") });
  assert.equal(monthlyDownload.status, 200, "o job de diárias não pede os quatro perfis");
});
