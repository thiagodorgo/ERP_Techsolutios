import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { buildAccrualParams, summarizeAccrual } from "../src/modules/charging/charge.accrual.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-26 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Json = Record<string, any>;
type FrozenRow = { entered_at: Date; frozen_at: Date | null; status: string };

function financialProjection(row: FrozenRow, now: Date): { nAccrue: number; value: string } {
  const asOf = row.frozen_at && row.frozen_at < now ? row.frozen_at : now;
  const summary = summarizeAccrual(buildAccrualParams({
    enteredAt: row.entered_at,
    timezone: "UTC",
    model: "ROLLING_24H",
    cap: "UNLIMITED",
    suspensions: [],
  }, asOf));
  return { nAccrue: summary.nAccrue, value: (summary.nAccrue * 40).toFixed(2) };
}

test("T-26: rota preserva frozen_at e projecao financeira de processo ja congelado", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;
  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const tenant = { id: randomUUID(), name: `T26 ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = { id: randomUUID(), tenantId: tenant.id, name: "Operador T-26", email: `t26-${randomUUID().slice(0, 8)}@example.com`, roles: ["manager"] as const, branchIds: [] as const, teams: [] as const, status: "active" as const, createdAt: new Date() };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t26-${tenant.id.slice(0, 8)}` } });
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil T-26", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "UNLIMITED" } });
    const t0 = new Date(Date.now() - 10 * 86_400_000);
    const enteredAt = new Date(t0.getTime() - 10 * 86_400_000);
    const exitAt = new Date(t0.getTime() + 9 * 86_400_000);
    const impoundProcess = await admin.impoundProcess.create({ data: {
      tenant_id: tenant.id, profile_id: profile.id, regime_scope: profile.scope,
      regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
      regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
      status: "DIRECT_RECYCLING", entered_at: enteredAt, frozen_at: t0, origin_authority: "Autoridade T-26",
      vehicle_unidentified: true, unidentified_reason: "T-26", custody_seq_head: 0,
    } });
    const beforeRow: FrozenRow = { entered_at: enteredAt, frozen_at: t0, status: process.status };
    const beforeProjection = financialProjection(beforeRow, exitAt);
    for (let period = 1; period <= beforeProjection.nAccrue; period += 1) {
      await admin.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount)
        VALUES (${tenant.id}::uuid, ${impoundProcess.id}::uuid, 'DAILY', ${period}, ${(new Date(enteredAt.getTime() + period * 86_400_000)).toISOString().slice(0, 10)}::date, 1, 40.00, 40.00)
      `;
    }

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "manager", "x-permissions": "impound:read,impound:transition,release:approve" };
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${impoundProcess.id}/exits`, {
      method: "POST",
      headers,
      body: JSON.stringify({ destination_type: "OTHER", exit_at: exitAt.toISOString(), reason: "T-26 preserva congelamento", ...(await authorizedExit({ tenantId: tenant.id }, impoundProcess.id, admin)) }),
    });
    const body = (await response.json()) as Json;
    assert.equal(response.status, 201, JSON.stringify(body));

    const observer = createPrismaClient(connectionString);
    try {
      const after = await observer.impoundProcess.findUniqueOrThrow({ where: { id: impoundProcess.id } });
      const afterRow: FrozenRow = { entered_at: after.entered_at!, frozen_at: after.frozen_at, status: after.status };
      const afterProjection = financialProjection(afterRow, exitAt);
      const ledger = await observer.processCharge.aggregate({ where: { tenant_id: tenant.id, process_id: impoundProcess.id, kind: "DAILY" }, _sum: { total_amount: true }, _count: { _all: true } });
      assert.equal(after.status, "TRANSFERRED_OUT");
      assert.equal(after.frozen_at?.getTime(), t0.getTime(), "frozen_at anterior nao pode ser sobrescrito");
      assert.deepEqual(afterProjection, beforeProjection, "nAccrue e valor projetado permanecem iguais");
      assert.equal(ledger._count._all, beforeProjection.nAccrue, "as diarias ja acumuladas permanecem no ledger");
      assert.equal(ledger._sum.total_amount?.toFixed(2), beforeProjection.value);

      const open = await admin.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, regime_scope: profile.scope,
        regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
        status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 3_600_000), origin_authority: "Autoridade T-26 controle",
        vehicle_unidentified: true, unidentified_reason: "T-26 controle", custody_seq_head: 0,
      } });
      const openExitAt = new Date(Date.now() - 60_000);
      const openResponse = await fetch(`${baseUrl}/api/v1/impound-processes/${open.id}/exits`, {
        method: "POST", headers,
        body: JSON.stringify({ destination_type: "OTHER", exit_at: openExitAt.toISOString(), reason: "T-26 congela processo aberto", ...(await authorizedExit({ tenantId: tenant.id }, open.id, admin)) }),
      });
      assert.equal(openResponse.status, 201, await openResponse.text());
      const openAfter = await observer.impoundProcess.findUniqueOrThrow({ where: { id: open.id } });
      const openAct = await observer.processExit.findFirstOrThrow({ where: { tenant_id: tenant.id, process_id: open.id } });
      assert.equal(openAct.exit_at.getTime(), openExitAt.getTime(), "a data digitada fica no ato");
      assert.equal(openAfter.frozen_at?.getTime(), openAct.recorded_at.getTime(), "processo sem congelamento congela na hora do registro");
    } finally {
      await observer.$disconnect();
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
