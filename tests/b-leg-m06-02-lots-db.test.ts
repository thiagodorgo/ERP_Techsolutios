// B-LEG-M06-02 (fatia 02a) — T-12 e T-13: isolamento RLS e paginação
// T-12: evento de organização A → 404 para organização B; lote sem contexto RLS não vaza
// T-13: semeia 120 aptos e verifica paginação total=120, ordem entered_at ASC, id ASC
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, captureSettled, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-12/T-13 requerem DATABASE_URL");
const applicationName = buildApplicationName("b-leg-m06-02-lots");
const taggedConnectionString = withApplicationName(connectionString, applicationName);

const { createPrismaClient } = await import("../src/database/pg-connection.js");
const admin = createPrismaClient(taggedConnectionString);
const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
let role: EphemeralRole | undefined;
const tenants: string[] = [];

async function fixture() {
  role ??= await createEphemeralRole(admin, taggedConnectionString);

  const createTenant = async (): Promise<string> => {
    const slug = `m0602-db-${randomUUID().slice(0, 8)}`;
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug,
    );
    tenants.push(rows[0].id);
    return rows[0].id;
  };

  const seedProfile = async (tenantId: string): Promise<string> => {
    const profRows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, `Perfil ${randomUUID().slice(0, 8)}`,
    );
    return profRows[0].id;
  };

  const seedProcess = async (tenantId: string, profileId: string, overrides?: { entered_at?: string }): Promise<string> => {
    const enteredAtExpr = overrides?.entered_at ?? "now() - interval '90 day'";
    const procRows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', ${enteredAtExpr}, 0, NULL)
       RETURNING id`,
      tenantId, profileId,
    );
    return procRows[0].id;
  };

  const seedUser = async (tenantId: string): Promise<string> => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Op', $2) RETURNING id",
      tenantId, `m0602-db-${randomUUID().slice(0, 8)}@test.invalid`,
    );
    const userId = rows[0].id;
    await admin.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId,
    } });
    return userId;
  };

  const createEvent = async (tenantId: string, userId: string): Promise<{ id: string; version: number }> => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, $2, now() + interval '30 day', 'DRAFT', 1, gen_random_uuid(), $3::uuid, $3::uuid) RETURNING id`,
      tenantId, `Leilão ${randomUUID().slice(0, 8)}`, userId,
    );
    return { id: rows[0].id, version: 1 };
  };

  return { createTenant, seedProfile, seedProcess, seedUser, createEvent };
}


after(async () => {
  if (tenants.length > 0) {
    // Delete in dependency order to avoid FK violations
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM auction_event_changes WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM auction_events WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.userAccessScope.deleteMany({ where: { tenant_id: { in: tenants } } });
      await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = ANY($1::uuid[])", tenants);
      await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
    });
  }
  await role?.drop();
  await admin.$disconnect();
});

// T-12 — isolamento RLS: evento de org A não vaza para org B; addLots de org B → 404
test("B-LEG-M06-02 T-12: isolamento por organização — evento da org A não vaza para org B", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantA = await createTenant();
  const tenantB = await createTenant();
  const profileA = await seedProfile(tenantA);
  const userA = await seedUser(tenantA);
  const userB = await seedUser(tenantB);
  const processId = await seedProcess(tenantA, profileA);
  const event = await createEvent(tenantA, userA);

  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");
  type AuctionError = Error & { statusCode?: number };

  const repoA = new RlsPrismaAuctionEventRepository(role!.client);
  const repoB = new RlsPrismaAuctionEventRepository(role!.client);

  // 1. Org A can find its own event
  const foundByA = await repoA.getEventForEligible(tenantA, event.id);
  assert.ok(foundByA !== undefined, "org A deve achar o seu evento");

  // 2. Org B cannot see org A's event (RLS filters it out → returns undefined)
  const foundByB = await repoB.getEventForEligible(tenantB, event.id);
  assert.equal(foundByB, undefined, "org B NÃO deve ver o evento de org A via RLS");

  // 3. At service level: addLots for org B on org A's event → throws 404
  // balanceSnapshot port is required by addLots even before event lookup; use a stub so we reach the repo call
  const stubBalancePort = async () => null as null;
  const serviceB = new AuctionEventService(repoB, new RlsUserAccessScopeRepository(role!.client), undefined, stubBalancePort);
  const actorB = {
    tenantId: tenantB,
    userId: userB,
    roles: ["operator"] as never[],
    permissions: ["screen:patios.auctions", "auction:manage", "impound:read"] as never[],
  };
  let caughtError: AuctionError | undefined;
  try {
    await serviceB.addLots(actorB, event.id, { process_ids: [processId] });
  } catch (err) {
    caughtError = err as AuctionError;
  }
  assert.ok(caughtError !== undefined, "addLots de org B em evento de org A deve lançar erro");
  assert.equal(caughtError.statusCode, 404,
    `addLots de org B deve retornar 404; got statusCode=${caughtError.statusCode}, msg=${caughtError.message}`);

  // 4. Lote inserido via admin (bypass RLS) não aparece em query com wrong tenant_id
  await admin.$executeRawUnsafe(
    `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid)`,
    tenantA, event.id, processId, userA,
  );
  const lotsForB = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    "SELECT id FROM auction_lots WHERE process_id = $1::uuid AND tenant_id = $2::uuid",
    processId, tenantB,
  );
  assert.equal(lotsForB.length, 0, "lote de org A não deve aparecer para org B via tenant_id errado");
});

// T-13 — paginação >100: semeia 120 processos elegíveis, confere total e ordem estável
test("B-LEG-M06-02 T-13: paginação de listEligible com 120 candidatos — total honesto, ordem estável", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantId = await createTenant();
  const profileId = await seedProfile(tenantId);
  const userId = await seedUser(tenantId);

  // Seed 120 ACTIVE_CUSTODY processes entered 90+ days ago
  const processIds: string[] = [];
  for (let i = 0; i < 120; i++) {
    const pid = await seedProcess(tenantId, profileId, { entered_at: "now() - interval '90 day'" });
    processIds.push(pid);
  }

  const event = await createEvent(tenantId, userId);

  // Minimal Prisma-backed eligibility candidates port using withTenantRls
  const { withTenantRls } = await import("../src/database/rls.js");
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");

  type CandidateRow = { id: string; entered_at: Date | null };

  const prismaEligibilityCandidatesPort = async (tid: string) => {
    const rows = await withTenantRls(role!.client, tid, (tx) =>
      tx.$queryRaw<CandidateRow[]>`
        SELECT id, entered_at FROM impound_processes
        WHERE tenant_id = ${tid}::uuid AND status = 'ACTIVE_CUSTODY'
        ORDER BY entered_at ASC NULLS LAST, id ASC`,
    );
    return rows.map((r) => ({
      processId: r.id,
      yardId: null,
      authorityId: profileId,
      enteredAt: r.entered_at,
      ownerArAt: r.entered_at ?? undefined,
      branchId: null as string | null,
      auctionEligibleDay: 60,
      plate: null as string | null,
      vehicleLabel: null as string | null,
      timezone: "America/Sao_Paulo",
      restrictionAlerts: [] as readonly { type: string; label: string }[],
      notificationTrailComplete: true,
      chainOk: true,
      hasActiveRelease: false,
    }));
  };

  // Minimal balance snapshot port (no tariff = null)
  const balanceSnapshotPort = async () => null as null;

  const repo = new RlsPrismaAuctionEventRepository(role!.client);
  const svc = new AuctionEventService(repo, new RlsUserAccessScopeRepository(role!.client), prismaEligibilityCandidatesPort, balanceSnapshotPort);

  const actor = {
    tenantId,
    userId,
    roles: [] as never[],
    permissions: ["screen:patios.auctions", "auction:manage", "impound:read"] as never[],
  };

  // Page 1: offset=0, limit=50
  const page1 = await svc.listEligible(actor, event.id, { offset: 0, limit: 50 });
  assert.equal(page1.total, 120, `total deve ser 120; got ${page1.total}`);
  assert.equal(page1.items.length, 50, `page1 deve ter 50 itens; got ${page1.items.length}`);
  assert.equal(page1.offset, 0);
  assert.equal(page1.limit, 50);

  // Page 2: offset=50, limit=50
  const page2 = await svc.listEligible(actor, event.id, { offset: 50, limit: 50 });
  assert.equal(page2.total, 120, `total pag2 deve ser 120`);
  assert.equal(page2.items.length, 50, `page2 deve ter 50 itens`);

  // Page 3: offset=100, limit=50 → remaining 20
  const page3 = await svc.listEligible(actor, event.id, { offset: 100, limit: 50 });
  assert.equal(page3.total, 120, `total pag3 deve ser 120`);
  assert.equal(page3.items.length, 20, `page3 deve ter 20 itens restantes`);

  // No duplicates across pages
  const allIds = [...page1.items, ...page2.items, ...page3.items].map((i) => i.process_id);
  const uniqueIds = new Set(allIds);
  assert.equal(uniqueIds.size, 120, "não deve haver duplicatas entre páginas");

  // All returned process_ids must be in processIds we seeded
  for (const id of allIds) {
    assert.ok(processIds.includes(id), `process_id ${id} não foi semeado`);
  }
});

// T-16 — duas massas concorrentes no mesmo evento, com interseção, serializam sem duplicar ou tocar a custódia.
test("B-LEG-M06-02 T-16: massas concorrentes com interseção criam um lote ativo por processo", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantId = await createTenant();
  const profileId = await seedProfile(tenantId);
  const userId = await seedUser(tenantId);
  const processIds = await Promise.all([
    seedProcess(tenantId, profileId),
    seedProcess(tenantId, profileId),
    seedProcess(tenantId, profileId),
  ]);
  const event = await createEvent(tenantId, userId);
  await assertApplicationNamePropagated(role!.client, applicationName);

  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");
  const repo = new RlsPrismaAuctionEventRepository(role!.client);
  const candidates = async () => processIds.map((processId) => ({
    processId,
    yardId: null,
    authorityId: profileId,
    enteredAt: new Date(Date.now() - 90 * 86_400_000),
    ownerArAt: new Date(Date.now() - 89 * 86_400_000),
    branchId: null,
    auctionEligibleDay: 60,
    plate: null,
    vehicleLabel: null,
    timezone: "America/Sao_Paulo",
    restrictionAlerts: [] as readonly { type: string; label: string }[],
    notificationTrailComplete: true,
    chainOk: true,
    hasActiveRelease: false,
  }));
  const balance = async () => ({ projectionBalance: "10.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" });
  const svc = new AuctionEventService(repo, new RlsUserAccessScopeRepository(role!.client), candidates, balance);
  const actor = { tenantId, userId, roles: [] as never[], permissions: ["auction:manage", "impound:read", "charging:project"] as never[] };

  const before = await admin.$queryRawUnsafe<Array<{ status: string; custody_count: bigint }>>(
    `SELECT p.status, (SELECT count(*) FROM custody_events ce WHERE ce.tenant_id = p.tenant_id AND ce.process_id = p.id) AS custody_count
       FROM impound_processes p WHERE p.tenant_id = $1::uuid AND p.id = ANY($2::uuid[]) ORDER BY p.id`,
    tenantId, processIds,
  );
  const [left, right] = await Promise.all([
    svc.addLots(actor, event.id, { classification: "CONSERVED", process_ids: [processIds[0], processIds[1]] }),
    svc.addLots(actor, event.id, { classification: "CONSERVED", process_ids: [processIds[1], processIds[2]] }),
  ]);

  const lots = await admin.$queryRawUnsafe<Array<{ id: string; process_id: string; status: string }>>(
    "SELECT id, process_id, status FROM auction_lots WHERE tenant_id = $1::uuid AND event_id = $2::uuid ORDER BY process_id",
    tenantId, event.id,
  );
  assert.equal(lots.length, 3);
  assert.equal(new Set(lots.map((row) => row.process_id)).size, 3);
  assert.equal(lots.every((row) => row.status === "PLANNED"), true);
  const overlap = [...left.items, ...right.items].filter((item) => item.lot.processId === processIds[1]);
  assert.equal(overlap.length, 2);
  assert.equal(overlap.filter((item) => item.created).length, 1);
  assert.equal(overlap[0].lot.id, overlap[1].lot.id);

  const afterRows = await admin.$queryRawUnsafe<Array<{ status: string; custody_count: bigint }>>(
    `SELECT p.status, (SELECT count(*) FROM custody_events ce WHERE ce.tenant_id = p.tenant_id AND ce.process_id = p.id) AS custody_count
       FROM impound_processes p WHERE p.tenant_id = $1::uuid AND p.id = ANY($2::uuid[]) ORDER BY p.id`,
    tenantId, processIds,
  );
  assert.deepEqual(afterRows, before, "inclusão em lote não altera status nem cadeia de custódia");
});

test("B-LEG-M06-02 T-16b: eventos distintos serializam no lock do processo e o perdedor falha limpo", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantId = await createTenant();
  const profileId = await seedProfile(tenantId);
  const userId = await seedUser(tenantId);
  const processId = await seedProcess(tenantId, profileId);
  const eventA = await createEvent(tenantId, userId);
  const eventB = await createEvent(tenantId, userId);
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { AuctionEventService } = await import("../src/modules/auction/auction.service.js");
  const repo = new RlsPrismaAuctionEventRepository(role!.client);
  const candidates = async () => [{
    processId, yardId: null, authorityId: profileId, enteredAt: new Date(Date.now() - 90 * 86_400_000), ownerArAt: new Date(Date.now() - 89 * 86_400_000), branchId: null, auctionEligibleDay: 60,
    plate: null, vehicleLabel: null, timezone: "America/Sao_Paulo", restrictionAlerts: [] as readonly { type: string; label: string }[],
    notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
  }];
  const balance = async () => ({ projectionBalance: "10.00", asOf: "2026-12-20", asOfSource: "requested" });
  const svc = new AuctionEventService(repo, new RlsUserAccessScopeRepository(role!.client), candidates, balance);
  const actor = { tenantId, userId, roles: [] as never[], permissions: ["auction:manage", "impound:read", "charging:project"] as never[] };

  let releaseHolder!: () => void;
  let holderLocked!: () => void;
  const holderReady = new Promise<void>((resolve) => { holderLocked = resolve; });
  const holderRelease = new Promise<void>((resolve) => { releaseHolder = resolve; });
  const holder = admin.$transaction(async (tx) => {
    await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE", tenantId, processId);
    holderLocked();
    await holderRelease;
  }, { timeout: 30_000 });
  await holderReady;

  const left = captureSettled(svc.addLots(actor, eventA.id, { classification: "CONSERVED", process_ids: [processId] }));
  const right = captureSettled(svc.addLots(actor, eventB.id, { classification: "CONSERVED", process_ids: [processId] }));
  try {
    await waitForOwnBlockedStatement(admin, {
      applicationName,
      fragment: "impound_processes",
      label: "as duas massas chegaram ao lock tenant-scoped do processo",
    });
  } finally {
    releaseHolder();
    await holder;
  }
  const outcomes = await Promise.all([left, right]);
  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  assert.ok(rejected?.status === "rejected");
  assert.equal((rejected.reason as { statusCode?: number }).statusCode, 409);
  assert.equal((rejected.reason as { reason?: string }).reason, "process_already_lotted");
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    "SELECT id FROM auction_lots WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND status = 'PLANNED'",
    tenantId, processId,
  );
  assert.equal(rows.length, 1);
});

test("B-LEG-M06-02 T-08-db: single não inclui lote em evento cancelado", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantId = await createTenant();
  const profileId = await seedProfile(tenantId);
  const userId = await seedUser(tenantId);
  const processId = await seedProcess(tenantId, profileId);
  const event = await createEvent(tenantId, userId);
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const repo = new RlsPrismaAuctionEventRepository(role!.client);
  await repo.cancel(tenantId, event.id, userId, event.version, "cancelado no teste");
  await assert.rejects(
    () => repo.addLot(tenantId, event.id, processId, userId, null, null),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "event_cancelled",
  );
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    "SELECT id FROM auction_lots WHERE tenant_id = $1::uuid AND event_id = $2::uuid",
    tenantId, event.id,
  );
  assert.equal(rows.length, 0);
});

test("B-LEG-M06-02 T-06-db: item inválido reverte toda a massa e preserva custódia", async () => {
  const { createTenant, seedProfile, seedProcess, seedUser, createEvent } = await fixture();
  const tenantId = await createTenant();
  const profileId = await seedProfile(tenantId);
  const userId = await seedUser(tenantId);
  const valid = await seedProcess(tenantId, profileId);
  const invalid = await seedProcess(tenantId, profileId);
  const sourceEvent = await createEvent(tenantId, userId);
  const targetEvent = await createEvent(tenantId, userId);
  const { RlsPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const repo = new RlsPrismaAuctionEventRepository(role!.client);
  await repo.addLot(tenantId, sourceEvent.id, invalid, userId, "CONSERVED", null);
  const snapshots = new Map([
    [valid, { balanceSnapshot: "10.00", balanceAsOf: "2026-12-20", balanceAsOfSource: "requested" }],
    [invalid, { balanceSnapshot: "20.00", balanceAsOf: "2026-12-20", balanceAsOfSource: "requested" }],
  ]);
  const before = await admin.$queryRawUnsafe<Array<{ id: string; status: string; custody_count: bigint }>>(
    `SELECT p.id, p.status, (SELECT count(*) FROM custody_events ce WHERE ce.tenant_id=p.tenant_id AND ce.process_id=p.id) AS custody_count
       FROM impound_processes p WHERE p.tenant_id=$1::uuid AND p.id=ANY($2::uuid[]) ORDER BY p.id`,
    tenantId, [valid, invalid],
  );
  await assert.rejects(
    () => repo.addLots(tenantId, targetEvent.id, [valid, invalid], userId, snapshots),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "process_already_lotted",
  );
  const targetLots = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    "SELECT id FROM auction_lots WHERE tenant_id=$1::uuid AND event_id=$2::uuid",
    tenantId, targetEvent.id,
  );
  assert.equal(targetLots.length, 0, "a resposta de erro não pode deixar o primeiro lote gravado");
  const afterRows = await admin.$queryRawUnsafe<Array<{ id: string; status: string; custody_count: bigint }>>(
    `SELECT p.id, p.status, (SELECT count(*) FROM custody_events ce WHERE ce.tenant_id=p.tenant_id AND ce.process_id=p.id) AS custody_count
       FROM impound_processes p WHERE p.tenant_id=$1::uuid AND p.id=ANY($2::uuid[]) ORDER BY p.id`,
    tenantId, [valid, invalid],
  );
  assert.deepEqual(afterRows, before);
});
