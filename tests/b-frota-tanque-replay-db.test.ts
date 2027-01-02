import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;

test("[FI-02-tanque-db] mesma chave com outro tanque recusa sem alterar o estoque", {
  skip: databaseUrl ? false : "Defina DATABASE_URL para os testes -db.",
}, async (t) => {
  assert.ok(databaseUrl);
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const connectionString = withApplicationName(databaseUrl, buildApplicationName("frota-tanque-replay"));
  const admin = createPrismaClient(connectionString);
  const prismaGlobal = globalThis as { prisma?: unknown };
  let server: Server | undefined;
  let role: EphemeralRole | undefined;
  let seededTenantId: string | undefined;
  t.after(async () => {
    try {
      if (server) {
        await closeServer(server);
        const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
        await drainCloudUsageBestEffortForTests();
      }
      const tenantId = seededTenantId;
      if (tenantId) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await sweepTenant(tx, tenantId, []);
        }, { timeout: 60_000 });
      }
    } finally {
      delete prismaGlobal.prisma;
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });

  const slug = `f0-tanque-${randomUUID()}`;
  const tenant = await admin.tenant.create({ data: { name: slug, slug, modules: ["vehicles"] } });
  const tenantId = tenant.id;
  seededTenantId = tenantId;
  role = await createEphemeralRole(admin, connectionString);
  prismaGlobal.prisma = role.client;

  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";
  const [{ env }, { createApp }, { signAccessToken }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/app.js"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
  const store = new InMemoryCoreSaasStore();
  store.saveTenant({ id: tenantId, name: slug, status: "active", modules: ["vehicles"], createdAt: new Date() });

  const user = await admin.user.create({ data: {
    tenant_id: tenantId, name: "Operação", email: `${slug}@example.invalid`, status: "active",
  } });
  store.saveUser({
    id: user.id, tenantId, name: user.name, email: user.email, roles: ["operator"], branchIds: [], teams: [],
    status: "active", createdAt: user.created_at,
  });
  const operator = await admin.role.create({ data: {
    tenant_id: tenantId, key: "operator", name: "Operação", scope: "tenant",
  } });
  await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: operator.id } });
  for (const key of ["fuel_logs:create", "fuel_logs:read", "screen:fleet.fuel"]) {
    const permission = await ensurePermission(admin, key);
    await admin.$executeRaw`
      INSERT INTO user_permission_grants
        (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${user.id}::uuid, ${permission.id}::uuid, 'allow',
        now() - interval '1 minute', now() + interval '1 day', 'Arranjo do teste do abastecimento',
        ${user.id}::uuid, ${user.id}::uuid)
    `;
  }
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["operator"] });

  const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio da Frota", address: "Rua de teste" } });
  await admin.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: yard.id, created_by: user.id, updated_by: user.id,
  } });
  const vehicle = await admin.vehicle.create({ data: {
    tenant_id: tenantId, plate: randomUUID().slice(0, 7).toUpperCase(), model: "Guincho", base_yard_id: yard.id,
  } });
  // O saldo do abastecimento interno usa custódia base. Os dois itens atendem ao mesmo posto interno.
  const tankIds: string[] = [];
  for (const sku of ["DIESEL-A", "DIESEL-B"]) {
    const tank = await admin.inventoryItem.create({ data: {
      tenant_id: tenantId, sku, name: `Tanque ${sku}`, unit: "L", is_fuel: true, avg_cost: 5.5,
    } });
    tankIds.push(tank.id);
    await admin.stockMovement.create({ data: {
      tenant_id: tenantId, item_id: tank.id, type: "entrada", quantidade_sinalizada: 1000, unit_cost: 5.5, custody_type: "base",
    } });
  }
  const [tankA, tankB] = tankIds;
  assert.ok(tankA && tankB);

  async function readState() {
    const logs = await admin.fuelLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } });
    const movements = await admin.stockMovement.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } });
    const balances = tankIds.map((itemId) => movements
      .filter((row) => row.item_id === itemId && row.custody_type === "base" && row.custody_vehicle_id === null)
      .reduce((balance, row) => balance + row.quantidade_sinalizada.toNumber(), 0));
    const titles = await admin.financialTitle.count({ where: { tenant_id: tenantId } });
    return { logs, movements, balances, titles };
  }

  server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(store))).listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now });

  const original = {
    vehicle_id: vehicle.id, operator_id: user.id, fuel_type: "diesel", liters: 100, total_value: 550, odometer: 50000,
    station: yard.name, station_type: "internal", stock_item_id: tankA, client_action_id: randomUUID(),
  };
  const otherTank = { ...original, stock_item_id: tankB };
  const post = (body: typeof original) => requestJson(baseUrl, "/api/v1/fuel-logs", {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body,
  });

  const initial = await readState();
  assert.deepEqual(initial.balances, [1000, 1000]);
  assert.deepEqual(initial.logs, []);
  assert.equal(initial.movements.length, 2);

  const first = await post(original);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const recorded = await readState();
  assert.equal(recorded.logs.length, 1);
  const [recordedLog] = recorded.logs;
  assert.ok(recordedLog);
  assert.equal(recordedLog.stock_item_id, tankA);
  assert.equal(recordedLog.fueled_at.toISOString(), now.toISOString());
  assert.deepEqual(recorded.balances, [900, 1000]);
  assert.equal(recorded.titles, 0);
  assert.deepEqual(recorded.movements.filter((row) => row.type === "entrada"), initial.movements);
  const exits = recorded.movements.filter((row) => row.type !== "entrada");
  assert.deepEqual(exits.map((row) => ({
    tank: row.item_id, type: row.type, source: row.source_type, fuelLog: row.source_id,
    quantity: row.quantidade_sinalizada.toNumber(),
  })), [{ tank: tankA, type: "saida", source: "fuel_log", fuelLog: recordedLog.id, quantity: -100 }]);

  const conflict = await post(otherTank);
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  assert.equal(conflict.body.error?.reason, "client_action_conflict");
  assert.equal(conflict.body.data, undefined);
  assert.deepEqual(await readState(), recorded, "a troca de tanque não altera nenhuma linha, movimento ou saldo");

  const replay = await post(original);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.replayed, true);
  assert.equal((first.body.data as { id: string }).id, recordedLog.id);
  assert.deepEqual(replay.body.data, first.body.data);
  assert.deepEqual(await readState(), recorded, "o reenvio preserva os IDs do abastecimento e da baixa");

  const fresh = await post({ ...otherTank, client_action_id: randomUUID() });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.deepEqual((await readState()).balances, [900, 900], "o segundo tanque aceita uma baixa com chave própria");
});
