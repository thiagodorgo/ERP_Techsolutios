import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = "charging:create,charging:entry_items,screen:impound_charges";

type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { readonly status: number; readonly body: Record<string, any> };

if (!connectionString) {
  test("T-J5-05 exige DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function call(actor: Actor, processId: string, item: Record<string, unknown>): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/entry-charges`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        "x-permissions": PERMISSIONS,
      },
      body: JSON.stringify({ clientActionId: randomUUID(), items: [item] }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, any> : {} };
  }

  async function counts(processId: string): Promise<{ charges: number; receipts: number; events: number }> {
    const [row] = await admin.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid) AS charges,
        (SELECT count(*)::int FROM charge_entry_receipts WHERE process_id = $1::uuid) AS receipts,
        (SELECT count(*)::int FROM custody_events WHERE process_id = $1::uuid AND type = 'CHARGE_ACCRUAL') AS events
    `, processId) as Array<{ charges: number; receipts: number; events: number }>;
    return row!;
  }

  async function seedWorld() {
    const slug = `j5-bounds-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    const branchId = await one(
      `INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'J5') RETURNING id`,
      tenantId,
    );
    const yardX = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio X', 'Rua 1') RETURNING id`,
      tenantId,
      branchId,
    );
    const yardY = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio Y', 'Rua 2') RETURNING id`,
      tenantId,
      branchId,
    );
    const actorX = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador X', $2, 'active') RETURNING id`,
      tenantId,
      `${slug}-x@example.invalid`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      tenantId,
      actorX,
      yardX,
    );
    const profileId = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const processFor = (yardId: string) => one(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now(), 'Órgão') RETURNING id`,
      tenantId,
      profileId,
      yardId,
    );
    const processes = {
      valid: await processFor(yardX),
      quantity: await processFor(yardX),
      unit: await processFor(yardX),
      product: await processFor(yardX),
      foreignYard: await processFor(yardY),
    };
    const tableId = await one(
      `INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`,
      tenantId,
    );
    const item = async (name: string, mode: "DISTANCE" | "AMOUNT", price: string) => {
      const catalogId = await one(
        `INSERT INTO service_catalog (tenant_id, name, is_active) VALUES ($1::uuid, $2, true) RETURNING id`,
        tenantId,
        name,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO tariffs
           (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, billing_mode)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'BRL', 'test', 'active', $5)`,
        tenantId,
        tableId,
        catalogId,
        price,
        mode,
      );
      return catalogId;
    };
    const distanceOne = await item("Distância 1", "DISTANCE", "1.00");
    const distanceOneOhOne = await item("Distância 1,01", "DISTANCE", "1.01");
    const amount = await item("Valor informado", "AMOUNT", "1.00");

    const slugB = `${slug}-b`;
    const tenantB = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slugB);
    const actorB = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador B', $2, 'active') RETURNING id`,
      tenantB,
      `${slugB}@example.invalid`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantB,
      actorB,
    );
    return {
      actorX: { tenantId, userId: actorX },
      actorB: { tenantId: tenantB, userId: actorB },
      processes,
      distanceOne,
      distanceOneOhOne,
      amount,
    };
  }

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    ) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  test("T-J5-05 rota e banco — teto, campos, atomicidade e isolamento de organização/pátio", async () => {
    const w = await seedWorld();
    const valid = await call(w.actorX, w.processes.valid, {
      serviceCatalogId: w.distanceOne,
      informedQuantity: "9999999999.99",
    });
    assert.equal(valid.status, 201, JSON.stringify(valid.body));
    assert.equal(valid.body.data.charges[0].totalAmount, "9999999999.99");

    for (const [label, processId, item, reason] of [
      ["quantity", w.processes.quantity, { serviceCatalogId: w.distanceOne, informedQuantity: "10000000000.00" }, "informed_quantity_out_of_range"],
      ["unit", w.processes.unit, { serviceCatalogId: w.amount, unitAmount: "10000000000.00" }, "unit_amount_out_of_range"],
      ["product", w.processes.product, { serviceCatalogId: w.distanceOneOhOne, informedQuantity: "9999999999.99" }, "total_amount_out_of_range"],
    ] as const) {
      const rejected = await call(w.actorX, processId, item);
      assert.equal(rejected.status, 422, `${label}: ${JSON.stringify(rejected.body)}`);
      assert.equal(rejected.body.error.reason, reason, label);
      assert.equal(rejected.body.error.details.itemIndex, 0, label);
      assert.deepEqual(await counts(processId), { charges: 0, receipts: 0, events: 0 }, label);
    }

    for (const [label, actor] of [["foreign yard", w.actorX], ["foreign organization", w.actorB]] as const) {
      const rejected = await call(actor, w.processes.foreignYard, {
        serviceCatalogId: w.distanceOne,
        informedQuantity: "10000000000.00",
      });
      assert.equal(rejected.status, 404, `${label}: ${JSON.stringify(rejected.body)}`);
      assert.equal(rejected.body.error.reason, "process_not_found", label);
    }
    assert.deepEqual(await counts(w.processes.foreignYard), { charges: 0, receipts: 0, events: 0 });
  });
}
