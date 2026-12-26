import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit, judicialMandado } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-19/T-20 exigem DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

test("T-19/T-20/T-21/T-22: rota real (outro destino e judicial) recusa leilao ativo e liberacao em curso com 409 exato e zero mutacao", async () => {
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
    const tenant = { id: randomUUID(), name: `T19T20 ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(),
      tenantId: tenant.id,
      name: "Operador T-19/T-20",
      email: `t19t20-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const,
      branchIds: [] as const,
      teams: [] as const,
      status: "active" as const,
      createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t19t20-${tenant.id.slice(0, 8)}` } });
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: "Perfil T-19/T-20", scope: "PUBLIC_AGREEMENT" },
    });
    const branchId = await insertFilialSql(admin, tenant.id);
    const yard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio T-19/T-20", address: "Endereco" },
    });
    const seed = (status: "AUCTION_ELIGIBLE" | "RELEASE_IN_PROGRESS") => admin.impoundProcess.create({
      data: {
        tenant_id: tenant.id,
        yard_id: yard.id,
        profile_id: profile.id,
        regime_scope: profile.scope,
        regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap,
        regime_release_requirements: profile.release_requirements,
        status,
        entered_at: new Date(Date.now() - 60_000),
        origin_authority: `Autoridade ${status}`,
        vehicle_unidentified: true,
        unidentified_reason: `Sonda ${status}`,
      },
    });
    const auction = await seed("AUCTION_ELIGIBLE");
    const release = await seed("RELEASE_IN_PROGRESS");

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json",
      "x-tenant-id": tenant.id,
      "x-user-id": user.id,
      "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:approve",
    };
    const state = async (processId: string) => {
      const [process, exits, events, linked] = await Promise.all([
        admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } }),
        admin.processExit.count({ where: { tenant_id: tenant.id, process_id: processId } }),
        admin.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: processId } }),
        admin.impoundProcess.count({ where: { tenant_id: tenant.id, origin_process_id: processId } }),
      ]);
      return { status: process.status, frozenAt: process.frozen_at?.toISOString() ?? null, exits, events, linked };
    };
    const post = async (processId: string) => fetch(`${baseUrl}/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        destination_type: "OTHER",
        exit_at: new Date().toISOString(),
        reason: "Guarda de exclusao mutua",
        ...(await authorizedExit({ tenantId: tenant.id }, processId, admin)),
      }),
    });
    // B-LEG-M01-01b (T-21/T-22) — a rota judicial dedicada recusa as mesmas situações com os MESMOS reasons
    // (assertJudicialExitOrigin), 409 exato e zero mutação. release:process soma-se a impound:transition.
    const judicialHeaders = { ...headers, "x-permissions": "impound:read,impound:transition,release:process" };
    const postJudicial = async (processId: string) => {
      const { document_id } = await judicialMandado({ tenantId: tenant.id }, processId, admin);
      return fetch(`${baseUrl}/api/v1/impound-processes/${processId}/judicial-exit`, {
        method: "POST",
        headers: judicialHeaders,
        body: JSON.stringify({
          court_case_number: "0001234-56.2026.8.26.0100",
          court_name: "1a Vara Civel",
          officer_name: "Oficial de Justica",
          officer_functional_id: "FUNC-123",
          order_reference: "Oficio 123/2026",
          document_id,
          exit_at: new Date().toISOString(),
        }),
      });
    };

    for (const [process, expectedReason] of [
      [auction, "exit_blocked_by_active_auction"],
      [release, "exit_blocked_by_active_release"],
    ] as const) {
      const before = await state(process.id);
      const response = await post(process.id);
      const body = await response.json() as { error?: { reason?: string } };
      assert.equal(response.status, 409, JSON.stringify(body));
      assert.equal(body.error?.reason, expectedReason);
      assert.deepEqual(await state(process.id), before, `${expectedReason}: resposta de erro implica banco identico`);

      const judicialBefore = await state(process.id);
      const judicialResponse = await postJudicial(process.id);
      const judicialBody = await judicialResponse.json() as { error?: { reason?: string } };
      assert.equal(judicialResponse.status, 409, JSON.stringify(judicialBody));
      assert.equal(judicialBody.error?.reason, expectedReason);
      assert.deepEqual(await state(process.id), judicialBefore, `${expectedReason} (judicial): resposta de erro implica banco identico`);
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
