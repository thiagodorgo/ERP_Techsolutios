import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-01c0-06 requires DATABASE_URL");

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
  const [{ RlsPrismaImpoundRepository }, { ImpoundService }] = await Promise.all([
    import("../src/modules/impound/impound-prisma.repository.js"),
    import("../src/modules/impound/impound.service.js"),
  ]);
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");

  const scopedReader = new RlsUserAccessScopeRepository(role.client);
  const auctionService = new AuctionEventService(new RlsPrismaAuctionEventRepository(role.client), scopedReader);
  const impoundService = new ImpoundService(new RlsPrismaImpoundRepository(role.client));
  const scopedImpoundService = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, scopedReader);

  const createTenant = async () => {
    const slug = `m0601c0-${randomUUID()}`;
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

  const seedProcess = async (tenantId: string, status = "ACTIVE_CUSTODY", yardId?: string) => {
    const profile = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, `Perfil ${randomUUID()}`,
    );
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem identificação', $4, now(), 0, NULL) RETURNING id`,
      tenantId, profile[0].id, yardId ?? null, status,
    );
    return rows[0].id;
  };

  const setEventFlags = async (tenantId: string, eventId: string, status: string) => {
    await admin.$executeRawUnsafe(
      `UPDATE auction_events
          SET status = $3,
              published_at = CASE WHEN $3 = 'PUBLISHED' THEN coalesce(published_at, now()) ELSE published_at END,
              cancelled_at = CASE WHEN $3 = 'CANCELLED' THEN now() ELSE cancelled_at END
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

  return { auctionService, impoundService, scopedImpoundService, createTenant, createBranch, createYard, seedProcess, setEventFlags, eventRow, createActorUser, restrictToBranch };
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

test("T-01c0-06 -db: resumo, funil, lote e publicar no Postgres sob papel sem bypass e ator restrito à filial A", async () => {
  const { auctionService, impoundService, scopedImpoundService, createTenant, createBranch, createYard, seedProcess, setEventFlags, eventRow, createActorUser, restrictToBranch } = await fixture();
  const tenantA = await createTenant();
  const tenantB = await createTenant();
  const actorUserId = await createActorUser(tenantA);
  const actorA = { tenantId: tenantA, userId: actorUserId, roles: ["tenant_admin"], permissions: ["impound:read", "auction:manage", "screen:patios.auctions"] } as const;
  const actorB = { tenantId: tenantB, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "auction:manage", "screen:patios.auctions"] } as const;
  const impoundActorA = { tenantId: tenantA, userId: actorUserId, roles: ["tenant_admin"], permissions: ["impound:read"] } as const;
  const impoundActorB = { tenantId: tenantB, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read"] } as const;
  const today = deriveBusinessDate(new Date());
  const branchA = await createBranch(tenantA, "Filial A");
  const branchB = await createBranch(tenantA, "Filial B");
  const yardA = await createYard(tenantA, branchA);
  const yardB = await createYard(tenantA, branchB);
  await createBranch(tenantB, "Filial B");
  await restrictToBranch(tenantA, actorUserId, branchA);

  const eventPlans: Array<{ name: string; auctionOn: string; classification: string | null; branchId: string | null; status: string }> = [
    { name: "Rascunho futuro A", auctionOn: addDays(today, 5), classification: "CONSERVED", branchId: branchA, status: "DRAFT" },
    { name: "Rascunho futuro B", auctionOn: addDays(today, 6), classification: "SCRAP", branchId: branchB, status: "DRAFT" },
    { name: "Rascunho sem classe", auctionOn: addDays(today, 10), classification: null, branchId: null, status: "DRAFT" },
    { name: "Rascunho passado A", auctionOn: addDays(today, -5), classification: "SCRAP", branchId: branchA, status: "DRAFT" },
    { name: "Publicado futuro A", auctionOn: addDays(today, 20), classification: "CONSERVED", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado futuro B", auctionOn: addDays(today, 21), classification: "SCRAP", branchId: branchB, status: "PUBLISHED" },
    { name: "Publicado hoje A", auctionOn: today, classification: "SCRAP", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado passado A", auctionOn: addDays(today, -3), classification: "UNRECOVERABLE", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado passado", auctionOn: addDays(today, -3), classification: "UNRECOVERABLE", branchId: null, status: "PUBLISHED" },
    { name: "Cancelado", auctionOn: addDays(today, 20), classification: null, branchId: null, status: "CANCELLED" },
  ];
  const seeded = new Map<string, { id: string; lots: number }>();
  for (const plan of eventPlans) {
    const created = await auctionService.create(actorA, {
      name: plan.name,
      auction_on: plan.auctionOn,
      classification: plan.classification,
      branch_id: plan.branchId,
      client_action_id: randomUUID(),
    });
    await setEventFlags(tenantA, created.event.id, plan.status);
    seeded.set(plan.name, { id: created.event.id, lots: 0 });
  }

  for (const [hostName, lotCount] of [["Publicado futuro A", 2], ["Rascunho futuro A", 1]] as const) {
    const host = seeded.get(hostName)!;
    for (let i = 0; i < lotCount; i += 1) {
      const processId = await seedProcess(tenantA, "ACTIVE_CUSTODY", yardA);
      await auctionService.addLot(actorA, host.id, { process_id: processId });
    }
    host.lots = lotCount;
  }

  const branchAStatuses = ["AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_PREP", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING"];
  for (const status of branchAStatuses) await seedProcess(tenantA, status, yardA);
  for (const status of ["AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]) await seedProcess(tenantA, status, yardB);

  const eligibleWithLotA = await seedProcess(tenantA, "AUCTION_ELIGIBLE", yardA);
  await auctionService.addLot(actorA, seeded.get("Rascunho futuro A")!.id, { process_id: eligibleWithLotA });

  const summary = await auctionService.summary(actorA, { month: today.slice(0, 7) });
  assert.equal(summary.active, 5);
  assert.equal(summary.draft, 2);
  assert.equal(summary.published, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.cancelled, 0);
  assert.equal(summary.next_30, 3);
  assert.equal(summary.next_7, 2);
  assert.equal(summary.no_classification, 0);
  assert.equal(summary.lots_upcoming, 4);
  assert.deepEqual(summary.branches.map((row) => row.id), [branchA]);
  assert.ok(summary.next_event);
  assert.equal(summary.next_event.id, seeded.get("Publicado hoje A")!.id);

  const funnel = await scopedImpoundService.auctionFunnel(impoundActorA);
  const stageCounts = new Map(funnel.stages.map((stage) => [stage.status, stage.count]));
  assert.equal(stageCounts.get("AUCTION_ELIGIBLE"), 4);
  assert.equal(stageCounts.get("AUCTION_PREP"), 2);
  assert.equal(stageCounts.get("LOTTED"), 1);
  assert.equal(stageCounts.get("AUCTIONED"), 1);
  assert.equal(stageCounts.get("AUCTION_CLOSED"), 1);
  assert.equal(stageCounts.get("DIRECT_RECYCLING"), 1);
  assert.equal(funnel.total, 10);
  assert.equal(funnel.eligible_without_lot.total, 3);
  assert.equal(funnel.eligible_without_lot.total, funnel.eligible_without_lot.by_vehicle_type.reduce((sum, row) => sum + row.count, 0));

  await seedProcess(tenantB, "AUCTION_ELIGIBLE");
  const foreignSummary = await auctionService.summary(actorB, { month: today.slice(0, 7) });
  assert.equal(foreignSummary.active, 0);
  assert.equal((await auctionService.list(actorB, {})).total, 0);
  const foreignFunnel = await impoundService.auctionFunnel(impoundActorB);
  assert.equal(foreignFunnel.total, 1);
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(auctionService.listLots(actorB, seeded.get("Publicado hoje A")!.id, {}), err404);
  await assert.rejects(auctionService.publish(actorB, seeded.get("Publicado hoje A")!.id, { expectedVersion: 1, edict_on: addDays(today, 1) }), err404);

  const patchHost = await auctionService.create(actorA, {
    name: "PATCH depois publica",
    auction_on: addDays(today, 30),
    classification: null,
    branch_id: branchA,
    client_action_id: randomUUID(),
  });
  await auctionService.update(actorA, patchHost.event.id, { expectedVersion: 1, name: "PATCH depois publica 2" });
  let oldVersionError: unknown;
  await assert.rejects(
    auctionService.publish(actorA, patchHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
    (error: unknown) => { oldVersionError = error; return (error as { statusCode?: number }).statusCode === 409; },
  );
  assert.equal((oldVersionError as { reason?: string }).reason, "version_conflict");
  assert.deepEqual(await eventRow(tenantA, patchHost.event.id), { status: "DRAFT", version: 2 });

  const raceHost = await auctionService.create(actorA, {
    name: "CORRIDA publicar",
    auction_on: addDays(today, 40),
    classification: "SCRAP",
    branch_id: branchA,
    client_action_id: randomUUID(),
  });
  await auctionService.addLot(actorA, raceHost.event.id, { process_id: await seedProcess(tenantA, "ACTIVE_CUSTODY", yardA) });
  const race = await Promise.allSettled([
    auctionService.publish(actorA, raceHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
    auctionService.publish(actorA, raceHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
  ]);
  assert.deepEqual(race.map((row) => row.status).sort(), ["fulfilled", "rejected"]);
  const rejected = race.find((row) => row.status === "rejected") as PromiseRejectedResult;
  assert.equal((rejected.reason as { statusCode?: number }).statusCode, 409);
  assert.deepEqual(await eventRow(tenantA, raceHost.event.id), { status: "PUBLISHED", version: 2 });
});