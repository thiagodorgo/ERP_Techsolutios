import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-02 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Json = Record<string, any>;

// B-LEG-M01-01b (T-02) — filas R/O no PG16 pela rota real: R={TRANSFERRED_OUT,RELEASED_BY_COURT},
// O={RELEASED_BY_COURT}, O⊂R; três tenants, paginação/ordem do servidor, placa refina sem eliminar a fila.
// M1 (tirar RELEASED_BY_COURT de R) mata este teste.
test("T-02: filas R/O no PG16 — conjuntos, O⊂R, tres tenants, paginacao e filtro de placa", async () => {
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

    const contexts: Array<{ tenant: { id: string }; user: { id: string }; profileId: string; yardId: string }> = [];
    for (const tag of ["A", "B", "C"]) {
      const tenant = { id: randomUUID(), name: `T02 ${tag} ${randomUUID().slice(0, 6)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
      const user = {
        id: randomUUID(), tenantId: tenant.id, name: `Operador ${tag}`,
        email: `t02-${tag.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`,
        roles: ["manager"] as const, branchIds: [] as const, teams: [] as const, status: "active" as const, createdAt: new Date(),
      };
      store.saveTenant(tenant);
      store.saveUser(user);
      await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t02-${tag.toLowerCase()}-${tenant.id.slice(0, 8)}` } });
      await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" } });
      const branchId = await insertFilialSql(admin, tenant.id);
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Patio ${tag}`, address: `Endereco ${tag}` } });
      contexts.push({ tenant, user, profileId: profile.id, yardId: yard.id });
    }

    const seed = async (context: (typeof contexts)[number], status: string, plate: string) => {
      const profile = await admin.jurisdictionProfile.findUniqueOrThrow({ where: { id: context.profileId } });
      return admin.impoundProcess.create({
        data: {
          tenant_id: context.tenant.id, yard_id: context.yardId, profile_id: profile.id,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
          status, entered_at: new Date(Date.now() - 86_400_000), origin_authority: `Autoridade ${plate}`,
          vehicle_unidentified: false, vehicle_plate: plate,
        },
      });
    };
    const A = contexts[0]!;
    await seed(A, "TRANSFERRED_OUT", "AAA0001");
    await seed(A, "TRANSFERRED_OUT", "AAA0002");
    await seed(A, "RELEASED_BY_COURT", "BBB0001");
    await seed(A, "RELEASED_BY_COURT", "BBB0002");
    await seed(A, "RELEASED_BY_COURT", "BBB0003");
    await seed(A, "RELEASED", "CCC0001");
    await seed(A, "ACTIVE_CUSTODY", "DDD0001");
    await seed(contexts[1]!, "RELEASED_BY_COURT", "EEE0001");

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headersFor = (context: (typeof contexts)[number]) => ({
      "content-type": "application/json", "x-tenant-id": context.tenant.id, "x-user-id": context.user.id, "x-role": "manager",
      "x-permissions": "impound:read,impound:read_other_destinations,impound:read_judicial_removals",
    });
    const get = async (context: (typeof contexts)[number], query: string) => {
      const response = await fetch(`${baseUrl}/api/v1/impound-processes?${query}`, { headers: headersFor(context) });
      const text = await response.text();
      assert.equal(response.status, 200, text);
      return { data: JSON.parse(text) as { items: Json[]; pagination: { total: number } } };
    };

    const r = await get(A, "queue=other_destinations&limit=50");
    assert.deepEqual([...new Set(r.data.items.map((item) => item.status))].sort(), ["RELEASED_BY_COURT", "TRANSFERRED_OUT"], "R = {TRANSFERRED_OUT, RELEASED_BY_COURT}");
    assert.equal(r.data.pagination.total, 5, "R total = 2 transferidos + 3 judiciais (tenant A)");

    const o = await get(A, "queue=judicial&limit=50");
    assert.deepEqual([...new Set(o.data.items.map((item) => item.status))], ["RELEASED_BY_COURT"], "O = {RELEASED_BY_COURT}");
    assert.equal(o.data.pagination.total, 3, "O total = 3 judiciais");

    const rIds = new Set(r.data.items.map((item) => item.id));
    for (const item of o.data.items) assert.ok(rIds.has(item.id), "O ⊂ R: todo item de O está em R");

    const page = await get(A, "queue=other_destinations&limit=2&offset=0");
    assert.equal(page.data.items.length, 2, "paginação do servidor respeita limit");
    assert.equal(page.data.pagination.total, 5, "total independe da página");

    const byPlate = await get(A, "queue=judicial&plate=BBB0002&limit=50");
    assert.equal(byPlate.data.pagination.total, 1, "placa refina sem eliminar o filtro de fila");
    assert.equal(byPlate.data.items[0].vehiclePlate, "BBB0002");
    assert.equal(byPlate.data.items[0].status, "RELEASED_BY_COURT");

    const b = await get(contexts[1]!, "queue=judicial&limit=50");
    assert.equal(b.data.pagination.total, 1, "fila é tenant-scoped");
    assert.equal(b.data.items.some((item) => item.vehiclePlate === "BBB0001"), false, "tenant B não vê processo de A");

    const c = await get(contexts[2]!, "queue=judicial&limit=50");
    assert.equal(c.data.pagination.total, 0, "tenant C sem saídas judiciais — lista vazia");
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
