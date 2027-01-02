import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const saldoInicial = 1000;
const litros = 100;
const tenants: string[] = [];
let admin: PrismaClient;
let papelEfemero: EphemeralRole | undefined;
let servidor: Server | undefined;
let baseUrl: string;
let memStore: InMemoryCoreSaasStore;

before(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "Defina DATABASE_URL para o teste de desativação de tanque.");
  admin = createPrismaClient(databaseUrl);
  papelEfemero = await createEphemeralRole(admin, databaseUrl);
  (globalThis as { prisma?: unknown }).prisma = papelEfemero.client;

  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  memStore = new InMemoryCoreSaasStore();
  servidor = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(memStore))).listen(0, "127.0.0.1");
  baseUrl = await getBaseUrl(servidor);
});

after(async () => {
  try {
    if (servidor?.listening) await closeServer(servidor);
    if (!servidor) return;
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await sweepTenant(tx, tenantId, []);
      }, { timeout: 60_000 });
    }
  } finally {
    try {
      await papelEfemero?.drop();
    } finally {
      await admin?.$disconnect();
      delete (globalThis as { prisma?: unknown }).prisma;
    }
  }
});

async function prepararTanque() {
  const slug = `tanque-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug, modules: ["vehicles"] } });
  tenants.push(tenantId);
  memStore.saveTenant({ id: tenantId, name: slug, status: "active", modules: ["vehicles"], createdAt: new Date() });

  const email = `${slug}@example.invalid`;
  const { id: userId } = await admin.user.create({
    data: { tenant_id: tenantId, name: slug, email, status: "active" },
  });
  memStore.saveUser({
    id: userId, tenantId, name: slug, email, roles: ["operator"], branchIds: [], teams: [],
    status: "active", createdAt: new Date(),
  });
  const { id: roleId } = await admin.role.create({
    data: { tenant_id: tenantId, key: "operator", name: "Operação", scope: "tenant" },
  });
  await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
  for (const key of ["fuel_logs:create", "fuel_logs:update", "screen:fleet.fuel"]) {
    const permission = await ensurePermission(admin, key);
    await admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "allow",
        expires_at: new Date(Date.now() + 86_400_000),
        reason: "Arranjo do teste de desativação", created_by: userId, updated_by: userId,
      },
    });
  }
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["operator"] });

  const { id: vehicleId } = await admin.vehicle.create({
    data: { tenant_id: tenantId, plate: "ABC1D23", model: "Guincho" },
  });
  const { id: itemId } = await admin.inventoryItem.create({
    data: { tenant_id: tenantId, sku: slug, name: "Diesel", unit: "L", is_fuel: true, avg_cost: 5.5 },
  });
  await admin.stockMovement.create({
    data: { tenant_id: tenantId, item_id: itemId, type: "entrada", quantidade_sinalizada: saldoInicial, unit_cost: 5.5 },
  });

  return { tenantId, userId, vehicleId, itemId, headers: { authorization: `Bearer ${token}` } };
}

async function estadoDoTanque(tenantId: string, itemId: string, fuelLogId: string) {
  const abastecimento = await admin.fuelLog.findFirstOrThrow({ where: { id: fuelLogId, tenant_id: tenantId } });
  const movimentos = await admin.stockMovement.findMany({ where: { tenant_id: tenantId, item_id: itemId } });
  const saidas = movimentos.filter((movimento) => movimento.source_type === "fuel_log" && movimento.source_id === fuelLogId);
  const estornos = movimentos.filter((movimento) => movimento.reverses_movement_id !== null);
  return {
    ativo: abastecimento.is_active,
    movimentos: movimentos.length,
    saidas: saidas.map((movimento) => Number(movimento.quantidade_sinalizada)),
    estornos: estornos.map((movimento) => ({
      ligadoABaixa: saidas.some((saida) => saida.id === movimento.reverses_movement_id),
      litros: Number(movimento.quantidade_sinalizada),
    })),
    saldo: movimentos
      .filter((movimento) => movimento.custody_type === "base" && movimento.custody_vehicle_id === null)
      .reduce((saldo, movimento) => saldo + Number(movimento.quantidade_sinalizada), 0),
  };
}

for (const isActive of [false, "false"] as const) {
  test(`[F0a-TANQUE] PATCH com ${JSON.stringify(isActive)} devolve uma vez, inclusive no reenvio`, async () => {
    const { tenantId, userId, vehicleId, itemId, headers } = await prepararTanque();
    const criado = await requestJson(baseUrl, "/api/v1/fuel-logs", {
      method: "POST",
      headers,
      body: {
        vehicle_id: vehicleId, operator_id: userId, fueled_at: "2026-01-02T10:00:00.000Z", fuel_type: "diesel", liters: litros,
        total_value: 550, odometer: 50000, station_type: "internal", stock_item_id: itemId,
      },
    });
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const dados = criado.body.data as { id: string; isActive: boolean };
    assert.equal(dados.isActive, true);
    assert.deepEqual(await estadoDoTanque(tenantId, itemId, dados.id), {
      ativo: true, movimentos: 2, saidas: [-litros], estornos: [], saldo: saldoInicial - litros,
    });

    for (const etapa of ["primeiro PATCH", "reenvio"]) {
      const resposta = await requestJson(baseUrl, `/api/v1/fuel-logs/${dados.id}`, {
        method: "PATCH",
        headers,
        body: { is_active: isActive },
      });
      assert.equal(resposta.status, 200, `${etapa}: ${JSON.stringify(resposta.body)}`);
      assert.equal((resposta.body.data as { isActive: boolean }).isActive, false, etapa);
      assert.deepEqual(await estadoDoTanque(tenantId, itemId, dados.id), {
        ativo: false, movimentos: 3, saidas: [-litros],
        estornos: [{ ligadoABaixa: true, litros }], saldo: saldoInicial,
      }, etapa);
    }
  });
}
