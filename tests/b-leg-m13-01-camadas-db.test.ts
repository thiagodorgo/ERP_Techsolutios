import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/index.js";
import { installFinalErrorHandler } from "../src/infra/http/final-error-handler.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M13-01 01a — as duas camadas que o -db principal não exercita:
// (1) o filtro tenant_id do repositório segura sozinho quando a conexão contorna o RLS (mata M-01);
// (2) o escopo de delegacia SEM filtro explícito exclui a OS sem processo por EXISTS (mata M-04).
const adminUrl = process.env.DATABASE_URL;

if (!adminUrl) {
  test("B-LEG-M13-01 camadas -db exige DATABASE_URL", { skip: "DATABASE_URL ausente" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";

  const admin = createPrismaClient(adminUrl, { max: 2 });
  let ephemeralRole: Awaited<ReturnType<typeof createEphemeralRole>>;
  const ids = { tenantA: randomUUID(), tenantB: randomUUID(), userA: randomUUID(), authorityA: randomUUID(), authorityA2: randomUUID(), authorityB: randomUUID() };
  const actorA = { tenantId: ids.tenantA, userId: ids.userA, roles: ["manager"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
  const processBase = { vehicle_unidentified: true, unidentified_reason: "fixture sem veículo", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [] };
  const common = { direction: "receivable", party_type: "customer", party_name: "Cliente", category: "Serviços", description: "Atendimento", currency: "BRL", issue_date: new Date("2026-11-01T00:00:00.000Z"), due_date: new Date("2026-11-30T00:00:00.000Z"), paid_amount: 0, status: "open", competencia: "2026-11" };

  // Uma OS por título (índice de um título original ativo por OS e direção); processo opcional por OS.
  async function titleOn(tenantId: string, document: string, amount: string, profileId: string | null | "avulso"): Promise<void> {
    let workOrderId: string | null = null;
    if (profileId !== "avulso") {
      workOrderId = randomUUID();
      await admin.workOrder.create({ data: { id: workOrderId, tenant_id: tenantId, code: `M1301C-${workOrderId}`, title: document } });
      if (profileId) await admin.impoundProcess.create({ data: { tenant_id: tenantId, profile_id: profileId, service_order_id: workOrderId, origin_authority: "Delegacia", ...processBase } });
    }
    await admin.financialTitle.create({ data: { ...common, tenant_id: tenantId, work_order_id: workOrderId, document, amount } });
  }

  test.before(async () => {
    ephemeralRole = await createEphemeralRole(admin, adminUrl, (url) => createPrismaClient(url, { max: 2 }));
    await admin.tenant.createMany({ data: [
      { id: ids.tenantA, name: "Organização camadas A", slug: `m1301c-a-${ids.tenantA}`, modules: ["finance"] },
      { id: ids.tenantB, name: "Organização camadas B", slug: `m1301c-b-${ids.tenantB}`, modules: ["finance"] },
    ] });
    await admin.jurisdictionProfile.createMany({ data: [
      { id: ids.authorityA, tenant_id: ids.tenantA, name: "Delegacia A", scope: "PUBLIC_AGREEMENT" },
      { id: ids.authorityA2, tenant_id: ids.tenantA, name: "Delegacia A2", scope: "PUBLIC_AGREEMENT" },
      { id: ids.authorityB, tenant_id: ids.tenantB, name: "Delegacia B", scope: "PUBLIC_AGREEMENT" },
    ] });
    await titleOn(ids.tenantA, "A-DELEG-1", "10.01", ids.authorityA);
    await titleOn(ids.tenantA, "A-DELEG-2", "0.07", ids.authorityA);
    await titleOn(ids.tenantA, "A-SEM-PROCESSO", "20.02", null);
    await titleOn(ids.tenantA, "A-AVULSO", "8.88", "avulso");
    await titleOn(ids.tenantA, "A-DELEG-A2", "1.11", ids.authorityA2);
    await titleOn(ids.tenantB, "B-DELEG", "999.99", ids.authorityB);
    await titleOn(ids.tenantB, "B-SEM-PROCESSO", "0.01", null);
  });

  test("setup: papel NOSUPERUSER NOBYPASSRLS e conexão admin que contorna o RLS", async () => {
    const posture = await admin.$queryRawUnsafe<{ rolsuper: boolean; rolbypassrls: boolean }[]>(`select rolsuper, rolbypassrls from pg_roles where rolname='${ephemeralRole.roleName}'`);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const [self] = await admin.$queryRawUnsafe<{ bypass: boolean }[]>("select (rolsuper or rolbypassrls) as bypass from pg_roles where rolname = current_user");
    assert.equal(self?.bypass, true);
  });

  test("M-01: com conexão que contorna o RLS, só o filtro tenant_id do repositório segura a organização B fora", async () => {
    const service = new ReportService(new PrismaReportRepository(admin), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
    const result = await service.listFinancialTitles(actorA, { view: "receivable_open", dateType: "due" }, { limit: 200, offset: 0 });
    const documents = result.items.map((item) => item.document).sort();
    assert.deepEqual(documents, ["A-AVULSO", "A-DELEG-1", "A-DELEG-2", "A-DELEG-A2", "A-SEM-PROCESSO"]);
    assert.ok(!documents.some((doc) => doc?.startsWith("B-")), "organização B vazou pela conexão sem RLS");
    const [db] = await admin.$queryRawUnsafe<{ n: bigint; s: string }[]>(`select count(*) n, coalesce(sum(amount),0)::text s from financial_titles where tenant_id='${ids.tenantA}' and direction='receivable' and deleted_at is null and status not in ('paid','cancelled')`);
    assert.equal(result.total, Number(db!.n)); assert.equal(result.totalAmount, db!.s); assert.equal(result.totalAmount, "40.09");
  });

  test("M-04: escopo de delegacia SEM filtro explícito exclui OS sem processo, avulso e outra delegacia; authority_id alheio → 403", async (t) => {
    const service = new ReportService(new PrismaReportRepository(ephemeralRole.client), { async listByUserForTenant() { return [{ scope_type: "AUTHORITY", jurisdiction_profile_id: ids.authorityA }]; } });
    const app = express(); app.use(express.json()); app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(() => Promise.resolve(service))); installFinalErrorHandler(app);
    const server: Server = app.listen(0, "127.0.0.1"); await new Promise<void>((resolve) => server.once("listening", resolve));
    t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { "x-tenant-id": ids.tenantA, "x-user-id": ids.userA, "x-role": "manager", "x-permissions": "reports:read,reports:money:read" };
    const response = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&limit=200`, { headers });
    assert.equal(response.status, 200);
    const payload = await response.json() as { data: { items: { document: string }[]; total: number; totalAmount: string } };
    assert.deepEqual(payload.data.items.map((item) => item.document).sort(), ["A-DELEG-1", "A-DELEG-2"]);
    assert.equal(payload.data.total, 2); assert.equal(payload.data.totalAmount, "10.08");
    const outside = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&authority_id=${ids.authorityA2}`, { headers });
    assert.equal(outside.status, 403);
  });

  test.after(async () => { await ephemeralRole.drop(); await admin.$disconnect(); });
}
