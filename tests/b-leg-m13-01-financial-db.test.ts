import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/index.js";
import { installFinalErrorHandler } from "../src/infra/http/final-error-handler.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { ExportJobStore, type ExportExecutor } from "../src/modules/reports/report.export-jobs.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { ReportError, type FinancialReportQuery } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const adminUrl = process.env.DATABASE_URL;

if (!adminUrl) {
  test("B-LEG-M13-01 financeiro -db exige DATABASE_URL", { skip: "DATABASE_URL ausente" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";

  const admin = createPrismaClient(adminUrl, { max: 2 });
  let ephemeralRole: Awaited<ReturnType<typeof createEphemeralRole>>;
  let runtime: ReturnType<typeof createPrismaClient>;
  const ids = {
    tenantA: randomUUID(), tenantB: randomUUID(), userA: randomUUID(),
    branchA: randomUUID(), uopA: randomUUID(), authorityA: randomUUID(), authorityB: randomUUID(),
    accountA: randomUUID(), documentTypeA: randomUUID(), historyA: randomUUID(), originA: randomUUID(), costCenterA: randomUUID(), launchA: randomUUID(),
    workA1: randomUUID(), workA0: randomUUID(), workA2: randomUUID(), workB1: randomUUID(), titleA1: randomUUID(), titleA0: randomUUID(), titlePaid: randomUUID(), titleB1: randomUUID(),
  };

  test.before(async () => {
    ephemeralRole = await createEphemeralRole(admin, adminUrl, (url) => createPrismaClient(url, { max: 2 }));
    runtime = ephemeralRole.client;
  });

  async function seed(): Promise<void> {
    await admin.tenant.createMany({ data: [
      { id: ids.tenantA, name: "Organização relatório A", slug: `m1301-a-${ids.tenantA}`, modules: ["finance"] },
      { id: ids.tenantB, name: "Organização relatório B", slug: `m1301-b-${ids.tenantB}`, modules: ["finance"] },
    ] });
    await admin.branch.createMany({ data: [
      { id: ids.branchA, tenant_id: ids.tenantA, name: "Filial A", code: `FA-${ids.branchA.slice(0, 8)}`, kind: "FILIAL" },
      { id: ids.uopA, tenant_id: ids.tenantA, name: "UOP A", code: `UA-${ids.uopA.slice(0, 8)}`, kind: "UOP" },
    ] });
    await admin.jurisdictionProfile.createMany({ data: [
      { id: ids.authorityA, tenant_id: ids.tenantA, name: "Delegacia A", scope: "PUBLIC_AGREEMENT" },
      { id: ids.authorityB, tenant_id: ids.tenantB, name: "Delegacia B", scope: "PUBLIC_AGREEMENT" },
    ] });
    await admin.financialAccount.create({ data: { id: ids.accountA, tenant_id: ids.tenantA, name: "Caixa A", kind: "cash", currency: "BRL" } });
    await admin.documentType.create({ data: { id: ids.documentTypeA, tenant_id: ids.tenantA, code: 1, name: "Boleto", short_name: `BL${ids.documentTypeA.slice(0, 2)}`, payment_method: "boleto" } });
    await admin.costCenter.create({ data: { id: ids.costCenterA, tenant_id: ids.tenantA, name: `Operação ${ids.costCenterA}` } });
    await admin.financialCategory.createMany({ data: [
      { id: ids.historyA, tenant_id: ids.tenantA, kind: "HISTORICO", name: `Remoção ${ids.historyA}` },
      { id: ids.originA, tenant_id: ids.tenantA, kind: "ORIGEM", name: `Ordem ${ids.originA}` },
    ] });
    await admin.workOrder.createMany({ data: [
      { id: ids.workA1, tenant_id: ids.tenantA, code: `WA1-${ids.workA1}`, title: "OS A1" },
      { id: ids.workA0, tenant_id: ids.tenantA, code: `WA0-${ids.workA0}`, title: "OS A0" },
      { id: ids.workA2, tenant_id: ids.tenantA, code: `WA2-${ids.workA2}`, title: "OS A2" },
      { id: ids.workB1, tenant_id: ids.tenantB, code: `WB1-${ids.workB1}`, title: "OS B1" },
    ] });
    await admin.financialTitleLaunch.create({ data: { id: ids.launchA, tenant_id: ids.tenantA, direction: "receivable", installments_count: 2, total_amount: 10.01, currency: "BRL", client_action_id: `m1301-${ids.launchA}`, request_fingerprint: "0".repeat(64), created_by: ids.userA } });
    const processBase = { vehicle_unidentified: true, unidentified_reason: "fixture sem veículo", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [] };
    await admin.impoundProcess.createMany({ data: [
      { tenant_id: ids.tenantA, profile_id: ids.authorityA, branch_id: ids.branchA, uop_id: ids.uopA, service_order_id: ids.workA1, origin_authority: "Delegacia A", ...processBase },
      { tenant_id: ids.tenantA, profile_id: ids.authorityA, branch_id: ids.branchA, uop_id: ids.uopA, service_order_id: ids.workA2, origin_authority: "Delegacia A", ...processBase },
      { tenant_id: ids.tenantB, profile_id: ids.authorityB, service_order_id: ids.workB1, origin_authority: "Delegacia B", ...processBase },
    ] });
    const common = { direction: "receivable", party_type: "customer", party_name: "Cliente", category: "Serviços", description: "Atendimento", currency: "BRL", issue_date: new Date("2026-11-01T00:00:00.000Z"), due_date: new Date("2026-11-30T00:00:00.000Z"), paid_amount: 0, status: "open", competencia: "2026-11" };
    await admin.financialTitle.createMany({ data: [
      { id: ids.titleA1, tenant_id: ids.tenantA, work_order_id: ids.workA1, account_id: ids.accountA, document_type_id: ids.documentTypeA, financial_category_id: ids.historyA, origin_category_id: ids.originA, cost_center_id: ids.costCenterA, document: "A1", launch_id: ids.launchA, installment_number: 1, installment_total: 2, amount: 10.01, ...common },
      { id: ids.titleA0, tenant_id: ids.tenantA, work_order_id: ids.workA0, document: "A0", amount: 20.02, ...common },
      { ...common, id: ids.titlePaid, tenant_id: ids.tenantA, work_order_id: ids.workA2, account_id: ids.accountA, document: "AP", amount: 0.30, paid_amount: 0.30, status: "paid" },
      { id: ids.titleB1, tenant_id: ids.tenantB, work_order_id: ids.workB1, document: "B1", amount: 999.99, ...common },
    ] });
    await admin.financialEntry.create({ data: { tenant_id: ids.tenantA, account_id: ids.accountA, title_id: ids.titlePaid, direction: "in", amount: 0.30, currency: "BRL", payment_method: "pix", occurred_at: new Date("2026-11-15T12:00:00.000Z"), competencia: "2026-11" } });
  }

  function serviceFor(scope: "authority" | "organization"): ReportService {
    return new ReportService(new PrismaReportRepository(runtime), {
      async listByUserForTenant() {
        return scope === "organization" ? [{ scope_type: "ORGANIZATION" }] : [{ scope_type: "AUTHORITY", jurisdiction_profile_id: ids.authorityA }];
      },
    });
  }

  class ManualExecutor implements ExportExecutor {
    private readonly tasks: (() => Promise<void>)[] = [];
    schedule(task: () => Promise<void>): void { this.tasks.push(task); }
    async runAll(): Promise<void> { for (const task of this.tasks.splice(0)) await task(); }
  }

  async function start(service: ReportService): Promise<{ server: Server; base: string }> {
    const app = express(); app.use(express.json()); app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(() => Promise.resolve(service))); installFinalErrorHandler(app);
    const server = app.listen(0); await new Promise<void>((resolve) => server.once("listening", resolve));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  test("setup: Postgres próprio e papel NOSUPERUSER NOBYPASSRLS", async () => {
    await seed();
    const posture = await admin.$queryRawUnsafe<{ rolsuper: boolean; rolbypassrls: boolean }[]>(`select rolsuper, rolbypassrls from pg_roles where rolname='${ephemeralRole.roleName}'`);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("T-11..T-17: rota real isola tenant, aplica autoridade por EXISTS, exclui OS sem processo e mantém centavos globais", async (t) => {
    const { server, base } = await start(serviceFor("authority")); t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const headers = { "x-tenant-id": ids.tenantA, "x-user-id": ids.userA, "x-role": "manager", "x-permissions": "reports:read,reports:money:read,reports:export" };
    const response = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&profile_id=${ids.authorityA}&limit=1`, { headers });
    assert.equal(response.status, 200); const payload = await response.json() as { data: { items: Array<Record<string, unknown>>; total: number; totalAmount: string } };
    assert.equal(payload.data.total, 1); assert.equal(payload.data.totalAmount, "10.01"); assert.deepEqual(payload.data.items.map((item) => item.id), [ids.titleA1]);
    assert.equal(payload.data.items[0]?.documentType, "Boleto"); assert.equal(payload.data.items[0]?.installment, "1/2");

    const maskedSearch = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&search=Cliente`, { headers });
    assert.equal(maskedSearch.status, 200);
    assert.equal((await maskedSearch.json() as typeof payload).data.total, 0);
    const documentSearch = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&search=A1`, { headers });
    assert.equal(documentSearch.status, 200);
    const byDocument = (await documentSearch.json() as typeof payload).data;
    assert.equal(byDocument.total, 1);
    assert.equal(byDocument.items[0]?.partyName, "C.");
    assert.ok(!payload.data.items.some((item) => item.id === ids.titleA0 || item.id === ids.titleB1));
    const outside = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&profile_id=${ids.authorityB}`, { headers }); assert.equal(outside.status, 403);
  });

  test("T-14: ator irrestrito vê título avulso/OS sem processo somente no próprio tenant", async () => {
    const result = await serviceFor("organization").listFinancialTitles({ tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true }, { view: "receivable_open", dateType: "due" }, { limit: 10, offset: 0 });
    assert.equal(result.total, 2); assert.equal(result.totalAmount, "30.03"); assert.ok(result.items.every((item) => item.id !== ids.titleB1));
  });

  test("A relação SQL retorna os totais por moeda do recorte para uma página com uma linha", async () => {
    await admin.financialTitle.update({ where: { id: ids.titleA0 }, data: { currency: "USD" } });
    try {
      const actor = { tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"] as const, permissions: ["reports:read", "reports:money:read"] as const, explicitPermissions: true };
      const result = await serviceFor("organization").listFinancialTitles(actor,
        { view: "receivable_open", dateType: "due" }, { limit: 1, offset: 0 });
      assert.equal(result.items.length, 1);
      assert.equal(result.total, 2);
      assert.deepEqual([result.currency, result.totalAmount, result.totalPaidAmount], [null, null, null]);
      assert.deepEqual(result.totalsByCurrency, [
        { currency: "BRL", totalAmount: "10.01", totalPaidAmount: "0.00" },
        { currency: "USD", totalAmount: "20.02", totalPaidAmount: "0.00" },
      ]);
    } finally {
      await admin.financialTitle.update({ where: { id: ids.titleA0 }, data: { currency: "BRL" } });
    }
  });

  test("T-12/T-15/T-16: vazio fecha, filtros usam FKs e vista paga usa occurred_at em janela semiaberta", async () => {
    const restricted = serviceFor("authority");
    const financialActor = { tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
    const filtered = await restricted.listFinancialTitles(financialActor, { view: "receivable_open", dateType: "due", documentTypeId: ids.documentTypeA, historyCategoryId: ids.historyA, costCenterId: ids.costCenterA, originCategoryId: ids.originA, accountId: ids.accountA }, { limit: 10, offset: 0 });
    assert.deepEqual(filtered.items.map((item) => item.id), [ids.titleA1]);
    const paid = await restricted.listFinancialTitles(financialActor, { view: "receivable_paid", dateType: "payment", from: new Date("2026-11-15T00:00:00.000Z"), toExclusive: new Date("2026-11-16T00:00:00.000Z") }, { limit: 10, offset: 0 });
    assert.deepEqual(paid.items.map((item) => item.id), [ids.titlePaid]); assert.equal(paid.totalPaidAmount, "0.30");
    const empty = new ReportService(new PrismaReportRepository(runtime), { async listByUserForTenant() { return []; } });
    const none = await empty.listFinancialTitles(financialActor, { view: "receivable_open", dateType: "due" }, { limit: 10, offset: 0 }); assert.equal(none.total, 0);
  });

  test("T-18: falha de auditoria com leitura no Postgres não deixa job ready nem auditoria de conclusão", async () => {
    class FailingAuditRepository extends PrismaReportRepository {
      override async listFinancialTitles(input: FinancialReportQuery) { return { ...(await super.listFinancialTitles(input)), total: 10_001 }; }
      override async recordExport(): Promise<void> { throw new Error("audit unavailable"); }
    }
    const before = await admin.auditLog.count({ where: { tenant_id: ids.tenantA, entity: "financial_titles_report" } });
    const executor = new ManualExecutor(); const service = new ReportService(new FailingAuditRepository(runtime), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } }, new ExportJobStore(), executor);
    const financialActor = { tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"], permissions: ["reports:read", "reports:money:read", "reports:export"], explicitPermissions: true };
    const requested = await service.requestExport(financialActor, { view: "receivable_open", dateType: "due" }, "csv"); assert.equal(requested.status, 202);
    if (requested.status !== 202) return;
    await executor.runAll();
    await assert.rejects(service.getExport(financialActor, requested.jobId), (error: unknown) => error instanceof ReportError && error.statusCode === 503);
    const after = await admin.auditLog.count({ where: { tenant_id: ids.tenantA, entity: "financial_titles_report" } }); assert.equal(after, before);
  });

  test("download financeiro revalida a redução de alcance persistida para o autor", async () => {
    class AsyncReportRepository extends PrismaReportRepository {
      override async listFinancialTitles(input: FinancialReportQuery) {
        const result = await super.listFinancialTitles(input);
        return input.limit === 1 && input.offset === 0 ? { ...result, total: 10_001 } : result;
      }
    }

    await admin.user.create({
      data: { id: ids.userA, tenant_id: ids.tenantA, name: "Autor do relatório", email: `${ids.userA}@example.test` },
    });
    const grant = await admin.userAccessScope.create({
      data: {
        tenant_id: ids.tenantA,
        user_id: ids.userA,
        scope_type: "ORGANIZATION",
        created_by: ids.userA,
        updated_by: ids.userA,
      },
    });
    const executor = new ManualExecutor();
    const service = new ReportService(new AsyncReportRepository(runtime), new RlsUserAccessScopeRepository(runtime), undefined, executor);
    const financialActor = { tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"], permissions: ["reports:read", "reports:money:read", "reports:export"], explicitPermissions: true };
    const requested = await service.requestExport(financialActor, { view: "receivable_open", dateType: "due" }, "csv");
    assert.equal(requested.status, 202);
    if (requested.status !== 202) return;
    assert.deepEqual(await service.getExport(financialActor, requested.jobId), requested);
    await executor.runAll();
    const completed = await service.getExport(financialActor, requested.jobId);
    assert.equal(completed.status, 200);
    if (completed.status === 200) assert.equal(completed.file.rowCount, 2);

    await admin.userAccessScope.update({
      where: { tenant_id_id: { tenant_id: ids.tenantA, id: grant.id } },
      data: { scope_type: "AUTHORITY", jurisdiction_profile_id: ids.authorityA },
    });
    await assert.rejects(async () => service.getExport(financialActor, requested.jobId), {
      statusCode: 404,
      code: "REPORT_EXPORT_NOT_FOUND",
      reason: "export_not_found",
    });
  });

  test.after(async () => { await ephemeralRole.drop(); await admin.$disconnect(); });
}
