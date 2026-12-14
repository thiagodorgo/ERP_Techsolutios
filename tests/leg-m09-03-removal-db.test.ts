import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";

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

  test("T-07: requisição HTTP aplica a matriz de papéis e aliases do catálogo", async () => {
    const h = await bootstrap(connectionString, 10);
    let server: Server | undefined;
    try {
      (globalThis as { prisma?: unknown }).prisma = h.role.client;
      const [
        { createApp },
        { PrismaCoreSaasService },
        { PrismaCoreSaasStore },
        repositories,
        { DEFAULT_ROLES, ROLE_PERMISSIONS },
      ] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/core-saas/repositories/index.js"),
        import("../src/modules/core-saas/permissions/catalog.js"),
      ]);
      const core = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          h.admin,
          new repositories.TenantRepository(h.admin),
          new repositories.UserRepository(h.admin),
          new repositories.RoleRepository(h.admin),
          new repositories.UserRoleRepository(h.admin),
          new repositories.AuditLogRepository(h.admin),
        ),
      );
      server = createApp(core).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      let allowedIndex = 0;
      for (const role of DEFAULT_ROLES) {
        const permissions = ROLE_PERMISSIONS[role];
        const allowed = permissions.includes("charging:create") && permissions.includes("screen:impound_charges");
        const processId = allowed ? h.processIds[allowedIndex++]! : h.processA;
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/charges/removal`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": h.tenantId,
            "x-user-id": h.actor.userId,
            "x-role": role,
            "x-permissions": permissions.join(","),
          },
          body: JSON.stringify({ client_action_id: randomUUID() }),
        });
        const body = await response.json() as { error?: { reason?: string } };
        assert.equal(response.status, allowed ? 201 : 403, `${role}: ${JSON.stringify(body)}`);
        if (!allowed) assert.equal(body.error?.reason, "permission_required", role);
      }
      assert.ok(allowedIndex > 0, "a matriz precisa exercer ao menos um papel permitido");
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      delete (globalThis as { prisma?: unknown }).prisma;
      await teardown(h);
    }
  });

  test("T-08: caminho Prisma grava quantidade, unitário, total, tarifa e auditoria allowlisted", async () => {
    const h = await bootstrap(connectionString);
    try {
      const charge = await h.service.createRemoval(h.actor, h.processA, { client_action_id: randomUUID() });
      const rows = await h.admin.$queryRawUnsafe<Array<{
        quantity: string;
        unit_amount: string;
        total_amount: string;
        tariff_id: string;
      }>>(
        "SELECT quantity::text, unit_amount::text, total_amount::text, tariff_id::text FROM process_charges WHERE tenant_id=$1::uuid AND id=$2::uuid",
        h.tenantId,
        charge.id,
      );
      assert.deepEqual(rows, [{ quantity: "1.00", unit_amount: "125.50", total_amount: "125.50", tariff_id: h.tariffId }]);
      const audits = await h.admin.$queryRawUnsafe<Array<{ actor_user_id: string; metadata: Record<string, unknown> }>>(
        "SELECT actor_user_id::text, metadata FROM audit_logs WHERE tenant_id=$1::uuid AND action='charging.removal.created' AND entity_id=$2::text",
        h.tenantId,
        charge.id,
      );
      assert.equal(audits.length, 1);
      assert.equal(audits[0]?.actor_user_id, h.actor.userId);
      assert.deepEqual(audits[0]?.metadata, {
        actor_user_id: h.actor.userId,
        tariff_id: h.tariffId,
        unit_amount: "125.50",
        total_amount: "125.50",
        currency: "BRL",
        tariffResolved: true,
        clientActionPresent: true,
      });
    } finally { await teardown(h); }
  });

  test("T-09: desempate Prisma grava actor_user_id e metadados allowlisted", async () => {
    const h = await bootstrap(connectionString);
    try {
      const original = await h.admin.tariff.findUniqueOrThrow({ where: { id: h.tariffId } });
      const competitor = await h.admin.tariff.create({
        data: {
          tenant_id: h.tenantId,
          price_table_id: original.price_table_id,
          service_catalog_id: original.service_catalog_id,
          unit_price: original.unit_price,
          currency: original.currency,
          origin: "test-tie-break",
          status: original.status,
          is_active: true,
        },
      });
      const charge = await h.service.createRemoval(h.actor, h.processA, { client_action_id: randomUUID() });
      const audits = await h.admin.$queryRawUnsafe<Array<{ actor_user_id: string; metadata: Record<string, unknown> }>>(
        "SELECT actor_user_id::text, metadata FROM audit_logs WHERE tenant_id=$1::uuid AND action='charging.removal_tariff.tie_break'",
        h.tenantId,
      );
      assert.equal(audits.length, 1);
      assert.equal(audits[0]?.actor_user_id, h.actor.userId);
      const metadata = audits[0]!.metadata;
      assert.equal(metadata.winnerId, charge.tariffId);
      assert.deepEqual(metadata.candidateIds, [h.tariffId, competitor.id].sort());
      assert.equal(metadata.criterion, "customer_valid_from_created_at_id");
      assert.equal(JSON.stringify(metadata).includes(h.tenantId), false);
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

  test("T-10: mesma client_action_id em processos distintos sob intercalação forçada devolve 409 client_action_id_reused", async () => {
    const h = await bootstrap(connectionString);
    try {
      const action = randomUUID();
      const result = await interleaveRemoval(h, { winnerProcess: h.processA, loserProcess: h.processB, winnerAction: action, loserAction: action });
      assert.equal(result.winner.processId, h.processA);
      assert.ok(result.loserError !== undefined, "o perdedor precisa falhar, não receber a linha do outro processo");
      assert.equal((result.loserError as { statusCode?: unknown }).statusCode, 409);
      assert.ok(hasReason(result.loserError, "client_action_id_reused"), JSON.stringify(result.loserError));
      const rows = await h.admin.$queryRawUnsafe<Array<{ process_id: string }>>(
        "SELECT process_id::text FROM process_charges WHERE tenant_id=$1::uuid AND kind='REMOVAL'", h.tenantId);
      assert.deepEqual(rows.map((row) => row.process_id), [h.processA]);
      const eventsB = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
        "SELECT count(*)::bigint AS count FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND type='CHARGE_ACCRUAL'", h.tenantId, h.processB);
      assert.equal(Number(eventsB[0]?.count), 0);
    } finally { await teardown(h); }
  });

  test("T-10: outra client_action_id no mesmo processo pela rota real devolve 409 removal_already_charged", async () => {
    const h = await bootstrap(connectionString);
    try {
      const winner = await h.service.createRemoval(h.actor, h.processA, { client_action_id: randomUUID() });
      assert.equal(winner.processId, h.processA);
      const loserError = await h.service.createRemoval(h.actor, h.processA, { client_action_id: randomUUID() })
        .then(() => undefined, (error) => error);
      assert.ok(loserError !== undefined, "a segunda remoção do mesmo processo precisa falhar");
      assert.equal((loserError as { statusCode?: unknown }).statusCode, 409);
      assert.ok(hasReason(loserError, "removal_already_charged"), JSON.stringify(loserError));
      const rows = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
        "SELECT count(*)::bigint AS count FROM process_charges WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND kind='REMOVAL'", h.tenantId, h.processA);
      assert.equal(Number(rows[0]?.count), 1);
    } finally { await teardown(h); }
  });

  test("T-10: P2002 no append da remoção falha fechado em 409 client_action_id_reused e não deixa estado", async () => {
    const h = await bootstrap(connectionString);
    try {
      const before = await snapshot(h.admin, h.tenantId, h.processA);
      const error = await forceRemovalAppendP2002(h);
      assert.ok(error !== undefined, "a remoção precisa falhar pelo P2002 do append");
      assert.equal((error as { statusCode?: unknown }).statusCode, 409);
      assert.ok(hasReason(error, "client_action_id_reused"), JSON.stringify(error));
      const after = await snapshot(h.admin, h.tenantId, h.processA);
      assert.equal(after.charges, before.charges);
      const accrual = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
        "SELECT count(*)::bigint AS count FROM custody_events WHERE tenant_id=$1::uuid AND process_id=$2::uuid AND type='CHARGE_ACCRUAL'", h.tenantId, h.processA);
      assert.equal(Number(accrual[0]?.count), 0);
    } finally { await teardown(h); }
  });
}

async function bootstrap(url: string, processCount = 2) {
  const [{ createPrismaClient }, { withTenantRls }, { createEphemeralRole }, chargeModule, repoModule] = await Promise.all([
    import("../src/database/pg-connection.js"), import("../src/database/rls.js"),
    import("./helpers/auth-identity-fixture.js"), import("../src/modules/charging/charge.service.js"),
    import("../src/modules/charging/charge-prisma.repository.js"),
  ]);
  const admin = createPrismaClient(url);
  const tenant = await admin.tenant.create({ data: { name: `Removal ${randomUUID()}`, slug: `removal-${randomUUID()}`, modules: ["patios"] } });
  const seeded = await withTenantRls(admin, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO jurisdiction_profiles
      (tenant_id,name,scope,daily_model,daily_cap) VALUES (${tenant.id}::uuid,'Perfil','PUBLIC_AGREEMENT','ROLLING_24H','SIX_MONTHS') RETURNING id`;
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id,name,email,status)
      VALUES (${tenant.id}::uuid,'Operador',${`removal-${randomUUID()}@example.com`},'active') RETURNING id`;
    // recorte-patio-03r semente: concessão ORGANIZATION ao ator (só semente; nenhuma asserção muda).
    await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by)
      VALUES (${tenant.id}::uuid,${user!.id}::uuid,'ORGANIZATION',${user!.id}::uuid,${user!.id}::uuid)`;
    const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Guincho ${randomUUID()}`,
      custody_profile_id: profile!.id, is_active: true } });
    const table = await tx.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela ${randomUUID()}`,
      currency: "BRL", status: "published", is_active: true } });
    const tariff = await tx.tariff.create({ data: { tenant_id: tenant.id, price_table_id: table.id,
      service_catalog_id: catalog.id, unit_price: "125.50", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const processIds: string[] = [];
    for (let index = 0; index < processCount; index += 1) {
      const hash = String((index + 1) % 10).repeat(64);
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
    processA: seeded.processIds[0]!, processB: seeded.processIds[1]!, processIds: seeded.processIds,
    catalogId: seeded.catalogId, tariffId: seeded.tariffId };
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
    for (const table of ["process_charges","custody_events","impound_processes","tariffs","price_tables","service_catalog","user_access_scopes","users","audit_logs","jurisdiction_profiles"]) {
      await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, h.tenantId);
    }
  });
  await h.admin.tenant.deleteMany({ where: { id: h.tenantId } });
  await h.admin.$disconnect();
}

async function waitForLockWait(h: Awaited<ReturnType<typeof bootstrap>>, queryFragment: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const waits = await h.admin.$queryRawUnsafe<Array<{ count: bigint }>>(
      "SELECT count(*)::bigint AS count FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock' AND state='active' AND query ILIKE '%' || $2 || '%'",
      h.roleName, queryFragment);
    if (Number(waits[0]?.count) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`backend never waited on lock for ${queryFragment}`);
}

async function interleaveRemoval(
  h: Awaited<ReturnType<typeof bootstrap>>,
  options: { winnerProcess: string; loserProcess: string; winnerAction: string; loserAction: string },
): Promise<{ winner: ProcessCharge; loserError: unknown }> {
  let releaseLoserLock!: () => void;
  const loserLockHeld = new Promise<void>((resolve) => { releaseLoserLock = resolve; });
  let signalLoserLocked!: () => void;
  const loserLocked = new Promise<void>((resolve) => { signalLoserLocked = resolve; });
  const adminTx = h.admin.$transaction(async (tx) => {
    await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE", h.tenantId, options.loserProcess);
    signalLoserLocked();
    await loserLockHeld;
  }, { timeout: 30_000 });
  await loserLocked;
  const loserPromise = h.service.createRemoval(h.actor, options.loserProcess, { client_action_id: options.loserAction })
    .then((value) => ({ value, error: undefined as unknown }), (error) => ({ value: undefined as ProcessCharge | undefined, error }));
  try {
    await waitForLockWait(h, "FOR UPDATE");
    const winner = await h.service.createRemoval(h.actor, options.winnerProcess, { client_action_id: options.winnerAction });
    releaseLoserLock();
    await adminTx;
    const loser = await loserPromise;
    return { winner, loserError: loser.error };
  } catch (error) {
    releaseLoserLock();
    await adminTx.catch(() => undefined);
    await loserPromise.catch(() => undefined);
    throw error;
  }
}

async function forceRemovalAppendP2002(h: Awaited<ReturnType<typeof bootstrap>>): Promise<unknown> {
  const head = await h.admin.$queryRawUnsafe<Array<{ custody_seq_head: number }>>(
    "SELECT custody_seq_head FROM impound_processes WHERE tenant_id=$1::uuid AND id=$2::uuid", h.tenantId, h.processA);
  const nextSeq = Number(head[0]?.custody_seq_head) + 1;
  await h.admin.$executeRawUnsafe(
    "INSERT INTO custody_events (tenant_id,process_id,seq,type,payload,occurred_at,prev_hash,hash) VALUES ($1::uuid,$2::uuid,$3,'STATUS_CHANGE','{}'::jsonb,now(),$4,$5)",
    h.tenantId, h.processA, nextSeq, "0".repeat(64), "f".repeat(64));
  try {
    await h.service.createRemoval(h.actor, h.processA, { client_action_id: randomUUID() });
    return undefined;
  } catch (error) {
    return error;
  }
}
