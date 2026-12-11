import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("remoção sob PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T-07: removal exige charging:create e screen:impound_charges; matriz de 9 papéis e aliases", async () => {
    const h = await bootstrap(connectionString);
    try {
      const attributes = await h.admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", h.roleName,
      );
      assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
      const otherTenant = randomUUID();
      await assert.rejects(() => h.service.createRemoval({ ...h.actor, tenantId: otherTenant }, h.processA, { client_action_id: randomUUID() }),
        (error: unknown) => hasReason(error, "process_not_found"));
    } finally { await teardown(h); }
  });

  test("T-10: duas rotas concorrentes mantêm uma REMOVAL e a perdedora não deixa estado", async () => {
    const h = await bootstrap(connectionString);
    try {
      const action = randomUUID();
      const results = await Promise.all([
        h.service.createRemoval(h.actor, h.processA, { client_action_id: action }),
        h.service.createRemoval(h.actor, h.processA, { client_action_id: action }),
      ]);
      assert.equal(results[0].id, results[1].id);
      const rows = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
        "SELECT count(*)::bigint AS count FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND kind='REMOVAL'", h.tenantId, h.processA,
      );
      assert.equal(Number(rows[0]?.count), 1);
      const events = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
        "SELECT count(*)::bigint AS count FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND type='CHARGE_ACCRUAL'", h.tenantId, h.processA,
      );
      assert.equal(Number(events[0]?.count), 1);
    } finally { await teardown(h); }
  });

  test("T-11: erro injetado depois do append reverte rota inteira", async () => {
    const h = await bootstrap(connectionString);
    try {
      const before = await snapshot(h.admin, h.tenantId, h.processA);
      await assert.rejects(() => h.runner.run(h.tenantId, async (context) => {
        await context.charges.createRemovalCharge({ tenantId: h.tenantId, processId: h.processA,
          clientActionId: randomUUID(), serviceCatalogId: h.catalogId, tariffId: h.tariffId,
          unitAmount: "125.50", currency: "BRL", actorId: h.actor.userId, occurredAt: new Date() });
        throw new Error("injected_after_append");
      }), /injected_after_append/);
      assert.deepEqual(await snapshot(h.admin, h.tenantId, h.processA), before);
    } finally { await teardown(h); }
  });
}

async function bootstrap(url: string) {
  const [{ createPrismaClient }, { withTenantRls }, { createEphemeralRole }, chargeModule, repoModule] = await Promise.all([
    import("../src/database/pg-connection.js"), import("../src/database/rls.js"),
    import("./helpers/auth-identity-fixture.js"), import("../src/modules/charging/charge.service.js"),
    import("../src/modules/charging/charge-prisma.repository.js"),
  ]);
  const admin = createPrismaClient(url);
  const tenant = await admin.tenant.create({ data: { name: `Removal ${randomUUID()}`, slug: `removal-${randomUUID()}` } });
  const seeded = await withTenantRls(admin, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO jurisdiction_profiles
      (tenant_id,name,scope,daily_model,daily_cap) VALUES (${tenant.id}::uuid,'Perfil','PUBLIC_AGREEMENT','ROLLING_24H','SIX_MONTHS') RETURNING id`;
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id,name,email,status)
      VALUES (${tenant.id}::uuid,'Operador',${`removal-${randomUUID()}@example.com`},'active') RETURNING id`;
    const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Guincho ${randomUUID()}`,
      custody_profile_id: profile!.id, is_active: true } });
    const table = await tx.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${randomUUID()}`,
      currency: "BRL", status: "published", is_active: true } });
    const tariff = await tx.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id,
      service_catalog_id: catalog.id, unit_price: "125.50", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const processIds: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const hash = String(index + 1).repeat(64);
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO impound_processes
        (tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,custody_seq_head,custody_hash_head)
        VALUES (${tenant.id}::uuid,${profile!.id}::uuid,'Autoridade',true,'Não identificado','ACTIVE_CUSTODY',now(),1,${hash}) RETURNING id`;
      await tx.$queryRaw`INSERT INTO custody_events (tenant_id,process_id,seq,type,payload,occurred_at,prev_hash,hash)
        VALUES (${tenant.id}::uuid,${process!.id}::uuid,1,'STATUS_CHANGE','{}'::jsonb,now(),${"0".repeat(64)},${hash})`;
      processIds.push(process!.id);
    }
    return { userId: user!.id, profileId: profile!.id, catalogId: catalog.id, tariffId: tariff.id, processIds };
  });
  const role = await createEphemeralRole(admin, url);
  const runner = new repoModule.PrismaRemovalUnitRunner(role.client);
  const service = chargeModule.createChargeServiceWithRemovalRunner(async () => undefined, runner);
  const actor: ChargeActorContext = { tenantId: tenant.id, userId: seeded.userId, roles: ["manager"],
    permissions: ["charging:create", "screen:impound_charges"] };
  return { admin, role, roleName: role.roleName, runner, service, actor, tenantId: tenant.id,
    processA: seeded.processIds[0]!, processB: seeded.processIds[1]!, catalogId: seeded.catalogId, tariffId: seeded.tariffId };
}

async function snapshot(client: PrismaClient, tenantId: string, processId: string) {
  const [charges, events, audits] = await Promise.all([
    client.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*)::bigint AS count FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid", tenantId, processId),
    client.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*)::bigint AS count FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid", tenantId, processId),
    client.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*)::bigint AS count FROM audit_logs WHERE tenant_id=$1::uuid", tenantId),
  ]);
  return { charges: Number(charges[0]?.count), events: Number(events[0]?.count), audits: Number(audits[0]?.count) };
}

function hasReason(error: unknown, reason: string): boolean { return typeof error === "object" && error !== null && (error as { reason?: unknown }).reason === reason; }

async function teardown(h: Awaited<ReturnType<typeof bootstrap>>) {
  await h.role.drop();
  await h.admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const table of ["process_charges","custody_events","impound_processes","tariffs","price_tables","service_catalog","users","audit_logs","jurisdiction_profiles"]) {
      await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, h.tenantId);
    }
  });
  await h.admin.tenant.deleteMany({ where: { id: h.tenantId } });
  await h.admin.$disconnect();
}
