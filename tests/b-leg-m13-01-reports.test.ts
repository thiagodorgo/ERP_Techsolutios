import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { buildReportExport } from "../src/modules/reports/report.export.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService, resetReportRuntimeForTests, getMemoryReportRepositoryForTests } from "../src/modules/reports/report.service.js";
import type { FinancialReportFilters, FinancialReportRow, ReportActor } from "../src/modules/reports/report.types.js";
import { ReportError } from "../src/modules/reports/report.types.js";
import { parseFinancialReportFilters } from "../src/modules/reports/report.validators.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const BRANCH_A = "44444444-4444-4444-8444-444444444444";
const BRANCH_B = "55555555-5555-4555-8555-555555555555";

const filters: FinancialReportFilters = { view: "receivable_open", dateType: "due" };
const actor: ReportActor = {
  tenantId: TENANT_A,
  userId: USER_A,
  roles: ["manager"],
  permissions: ["reports:read", "reports:money:read", "reports:export"],
  explicitPermissions: true,
};

function row(id: string, amount: string): FinancialReportRow {
  return {
    id,
    direction: "receivable",
    status: "open",
    partyName: `Cliente ${id}`,
    document: `DOC-${id}`,
    category: "Serviços",
    description: "Atendimento",
    amount,
    paidAmount: "0.00",
    currency: "BRL",
    issueDate: new Date("2026-11-01T00:00:00.000Z"),
    dueDate: new Date("2026-11-30T00:00:00.000Z"),
    paymentDate: null,
  };
}

test("catálogo separa leitura financeira e exportação por papel", () => {
  assert.ok(ROLE_PERMISSIONS.manager.includes("reports:money:read"));
  assert.ok(ROLE_PERMISSIONS.manager.includes("reports:export"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("reports:money:read"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("reports:export"));
  assert.ok(ROLE_PERMISSIONS.auditor.includes("reports:money:read"));
  assert.ok(!ROLE_PERMISSIONS.auditor.includes("reports:export"));
  assert.ok(!ROLE_PERMISSIONS.technician.includes("reports:money:read"));
  assert.ok(!ROLE_PERMISSIONS.field_dispatcher.includes("reports:money:read"));
});

test("repositório em memória isola organizações e calcula totais no servidor", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("a", "10.25"), row("b", "20.75")]);
  repository.setRows(TENANT_B, [row("foreign", "999.00")]);
  const result = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 50, offset: 0 });
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b"]);
  assert.equal(result.total, 2);
  assert.equal(result.totalAmount, "31.00");
});

test("escopo persistido limita a consulta e filtro fora do escopo falha fechado", async () => {
  const repository = new InMemoryReportRepository();
  const service = new ReportService(repository, {
    async listByUserForTenant() { return [{ scope_type: "BRANCH", branch_id: BRANCH_A }]; },
  });
  await service.listFinancialTitles(actor, filters, { limit: 10, offset: 0 });
  assert.deepEqual(repository.lastQuery?.allowedBranchIds, [BRANCH_A]);
  await assert.rejects(
    service.listFinancialTitles(actor, { ...filters, branchId: BRANCH_B }, { limit: 10, offset: 0 }),
    (error: unknown) => error instanceof ReportError && error.statusCode === 403 && error.reason === "scope_forbidden",
  );
});

test("filtros recusam período incompleto e filial junto com pátio", () => {
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_open", from: "2026-11-01" }), /filtros/i);
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_open", branch_id: BRANCH_A, yard_id: BRANCH_B }), /filtros/i);
});

test("filtro por pagamento usa a data da baixa", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [{ ...row("paid", "15.00"), status: "paid", paidAmount: "15.00", paymentDate: new Date("2026-11-15T12:00:00.000Z") }]);
  const service = new ReportService(repository);
  const result = await service.listFinancialTitles(actor, {
    view: "receivable_paid",
    dateType: "payment",
    from: new Date("2026-11-01T00:00:00.000Z"),
    toExclusive: new Date("2026-12-01T00:00:00.000Z"),
  }, { limit: 50, offset: 0 });
  assert.deepEqual(result.items.map((item) => item.id), ["paid"]);
});

test("consulta paginada mantém limite e totais sobre massa sintética de 100 mil itens", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: 100_000 }, (_, index) => row(String(index), "1.00")));
  const startedAt = performance.now();
  const result = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 200, offset: 50_000 });
  const elapsedMs = performance.now() - startedAt;
  assert.equal(result.items.length, 200);
  assert.equal(result.total, 100_000);
  assert.equal(result.totalAmount, "100000.00");
  assert.ok(elapsedMs < 10_000, `consulta sintética levou ${elapsedMs.toFixed(0)} ms`);
});

test("exportação acima de 10 mil linhas vira job, preserva ator e conclui", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: 10_001 }, (_, index) => row(String(index), "1.00")));
  const service = new ReportService(repository);
  const requested = await service.requestExport(actor, filters, "csv");
  assert.equal(requested.status, 202);
  if (requested.status !== 202) return;
  assert.throws(() => service.getExport({ ...actor, userId: "66666666-6666-4666-8666-666666666666" }, requested.jobId), /não foi encontrada/i);
  let completed = service.getExport(actor, requested.jobId);
  for (let attempt = 0; completed.status === 202 && attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    completed = service.getExport(actor, requested.jobId);
  }
  assert.equal(completed.status, 200);
  if (completed.status === 200) assert.equal(completed.file.rowCount, 10_001);
});

test("CSV e XLSX contêm exatamente as linhas filtradas; exportação é auditada por ator", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("a", "10.25"), row("b", "20.75")]);
  const service = new ReportService(repository);
  const result = await service.requestExport(actor, filters, "csv");
  assert.equal(result.status, 200);
  if (result.status !== 200) return;
  const csv = result.file.body.toString("utf8");
  assert.match(csv, /Cliente a/);
  assert.match(csv, /Cliente b/);
  assert.equal(result.file.rowCount, 2);
  assert.match(csv, /TOTAL;;;;;;;31\.00;0\.00;BRL/);
  assert.equal(repository.audits.length, 1);
  assert.equal(repository.audits[0]?.tenantId, TENANT_A);
  assert.equal(repository.audits[0]?.actorUserId, USER_A);
  assert.equal(repository.audits[0]?.metadata.record_count, 2);
  assert.ok(!Object.hasOwn(repository.audits[0]?.metadata ?? {}, "tenant_id"));

  const xlsx = buildReportExport("xlsx", filters, [row("a", "10.25")]);
  assert.equal(xlsx.body.subarray(0, 2).toString("ascii"), "PK");
  assert.equal(xlsx.rowCount, 1);
  const safeCsv = buildReportExport("csv", filters, [{ ...row("formula", "1.00"), partyName: "=HYPERLINK(1)" }]);
  assert.match(safeCsv.body.toString("utf8"), /'=HYPERLINK\(1\)/);
});

test("rotas reais exigem permissão monetária e ignoram tenant_id fornecido pelo cliente", async (t) => {
  resetReportRuntimeForTests();
  getMemoryReportRepositoryForTests().setRows(TENANT_A, [row("a", "10.25")]);
  getMemoryReportRepositoryForTests().setRows(TENANT_B, [row("foreign", "999.00")]);
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  t.after(() => close(server));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseHeaders = { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager" };

  const denied = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read" },
  });
  assert.equal(denied.status, 403);

  const invalid = await fetch(`${base}/api/v1/reports/financial-titles?view=unknown`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read" },
  });
  assert.equal(invalid.status, 400);

  const allowed = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&tenant_id=${TENANT_B}`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read" },
  });
  assert.equal(allowed.status, 200);
  const payload = await allowed.json() as { data: { items: { id: string }[] } };
  assert.deepEqual(payload.data.items.map((item) => item.id), ["a"]);

  getMemoryReportRepositoryForTests().setRows(TENANT_A, Array.from({ length: 10_001 }, (_, index) => row(String(index), "1.00")));
  const queued = await fetch(`${base}/api/v1/reports/financial-titles/export?view=receivable_open`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read,reports:export" },
  });
  assert.equal(queued.status, 202);
  const queuedPayload = await queued.json() as { data: { export_job_id: string } };
  let downloadStatus = 202;
  for (let attempt = 0; downloadStatus === 202 && attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const download = await fetch(`${base}/api/v1/reports/exports/${queuedPayload.data.export_job_id}`, {
      headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read,reports:export" },
    });
    downloadStatus = download.status;
    await download.arrayBuffer();
  }
  assert.equal(downloadStatus, 200);
});

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
