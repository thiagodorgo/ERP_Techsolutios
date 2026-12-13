import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-01c0-FX -db requires DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");
const admin = createPrismaClient(connectionString);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

async function fixture() {
  role ??= await createEphemeralRole(admin, connectionString!);
  const [{ RlsPrismaAuctionEventRepository }, { AuctionEventService }] = await Promise.all([
    import("../src/modules/auction/auction-prisma.repository.js"),
    import("../src/modules/auction/auction.service.js"),
  ]);
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");

  const createTenant = async () => {
    const slug = `fx859q-${randomUUID()}`;
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug,
    );
    tenants.push(rows[0].id);
    return rows[0].id;
  };

  const createBranch = async (tenantId: string, name: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id",
      tenantId, name, `${name.slice(0, 3).toUpperCase()}-${randomUUID().slice(0, 8)}`,
    );
    return rows[0].id;
  };

  const createYard = async (tenantId: string, branchId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, $4) RETURNING id",
      tenantId, branchId, `Pátio ${randomUUID().slice(0, 6)}`, "Endereço de teste",
    );
    return rows[0].id;
  };

  const seedProcess = async (tenantId: string, yardId: string, status = "ACTIVE_CUSTODY") => {
    const profile = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, `Perfil ${randomUUID()}`,
    );
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem identificação', $4, now(), 0, NULL) RETURNING id`,
      tenantId, profile[0].id, yardId, status,
    );
    return rows[0].id;
  };

  const setEventFlags = async (tenantId: string, eventId: string, status: string) => {
    await admin.$executeRawUnsafe(
      `UPDATE auction_events
          SET status = $3,
              published_at = CASE WHEN $3 = 'PUBLISHED' THEN coalesce(published_at, now()) ELSE published_at END
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      tenantId, eventId, status,
    );
  };

  const eventRow = async (tenantId: string, eventId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ status: string; version: number }>>(
      "SELECT status, version FROM auction_events WHERE tenant_id = $1::uuid AND id = $2::uuid",
      tenantId, eventId,
    );
    return rows[0];
  };

  const changeCount = async (tenantId: string, eventId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ count: bigint }>>(
      "SELECT count(*)::bigint AS count FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = $2::uuid",
      tenantId, eventId,
    );
    return Number(rows[0].count);
  };

  const createActorUser = async (tenantId: string) => {
    const user = await admin.user.create({
      data: { tenant_id: tenantId, name: "Ator restrito", email: `ator-${randomUUID()}@qateste.local`, status: "active" },
    });
    return user.id;
  };

  const restrictToBranch = async (tenantId: string, userId: string, branchId: string) => {
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: userId, scope_type: "BRANCH", branch_id: branchId, created_by: userId, updated_by: userId },
    });
  };

  const scopedService = (userIdArchive: string, branchId: string) => new AuctionEventService(
    new RlsPrismaAuctionEventRepository(role!.client),
    new RlsUserAccessScopeRepository(role!.client),
  );

  return {
    createTenant,
    createBranch,
    createYard,
    seedProcess,
    setEventFlags,
    eventRow,
    changeCount,
    createActorUser,
    restrictToBranch,
    scopedService,
  };
}

after(async () => {
  if (tenants.length) await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.$executeRawUnsafe("DELETE FROM user_access_scopes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_event_changes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_edicts WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_events WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM yards WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
  });
  await role?.drop();
  await admin.$disconnect();
});

test("T-01c0-FX-1 -db: resumo restrito à filial A não expõe evento nem filial da filial B", async () => {
  const { createTenant, createBranch, createActorUser, scopedService, restrictToBranch } = await fixture();
  const tenantId = await createTenant();
  const branchA = await createBranch(tenantId, "Filial A");
  const branchB = await createBranch(tenantId, "Filial B");
  const userId = await createActorUser(tenantId);
  const actorA = { tenantId, userId, roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] } as const;
  await restrictToBranch(tenantId, userId, branchA);
  const service = scopedService(userId, branchA);
  const today = deriveBusinessDate(new Date());

  const eventB = await service.create(actorA, {
    branch_id: branchB,
    name: "Oculto B",
    auction_on: today,
    classification: "CONSERVED",
    client_action_id: randomUUID(),
  });
  const eventA = await service.create(actorA, {
    branch_id: branchA,
    name: "Visível A",
    auction_on: addDays(today, 1),
    classification: "SCRAP",
    client_action_id: randomUUID(),
  });

  const summary = await service.summary(actorA, { month: today.slice(0, 7) });
  assert.equal(summary.active, 1);
  assert.equal(summary.next_event?.id, eventA.event.id);
  assert.deepEqual(summary.branches.map((row) => row.id), [branchA]);
});

test("T-01c0-FX-3 -db: publicar evento da filial B por ator da filial A devolve 404 e não escreve", async () => {
  const { createTenant, createBranch, createYard, seedProcess, createActorUser, scopedService, eventRow, changeCount, restrictToBranch } = await fixture();
  const tenantId = await createTenant();
  const branchA = await createBranch(tenantId, "Filial A");
  const branchB = await createBranch(tenantId, "Filial B");
  const yardB = await createYard(tenantId, branchB);
  const userId = await createActorUser(tenantId);
  const actorA = { tenantId, userId, roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] } as const;
  await restrictToBranch(tenantId, userId, branchA);
  const service = scopedService(userId, branchA);
  const today = deriveBusinessDate(new Date());

  const eventB = await service.create(actorA, {
    branch_id: branchB,
    name: "Evento B",
    auction_on: addDays(today, 5),
    classification: "CONSERVED",
    client_action_id: randomUUID(),
  });
  await service.addLot(actorA, eventB.event.id, { process_id: await seedProcess(tenantId, yardB) });
  const changesBefore = await changeCount(tenantId, eventB.event.id);

  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(service.publish(actorA, eventB.event.id, { expectedVersion: 1, edict_on: addDays(today, 5) }), err404);
  assert.deepEqual(await eventRow(tenantId, eventB.event.id), { status: "DRAFT", version: 1 });
  assert.equal(await changeCount(tenantId, eventB.event.id), changesBefore);
});