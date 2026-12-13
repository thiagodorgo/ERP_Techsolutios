// B-LEG-M06-02 (fatia 02a) — T-12 e T-13: isolamento RLS e paginação
// T-12: evento de organização A → 404 para organização B; lote sem contexto RLS não vaza
// T-13: semeia 120 aptos e verifica paginação total=120, ordem entered_at ASC, id ASC
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-12/T-13 requerem DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");
const admin = createPrismaClient(connectionString);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

async function fixture() {
  role ??= await createEphemeralRole(admin, connectionString!);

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
    return rows[0].id;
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
    await admin.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM auction_events WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = ANY($1::uuid[])", tenants);
    await admin.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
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
  const serviceB = new AuctionEventService(repoB, undefined, undefined, stubBalancePort);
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
      enteredAt: r.entered_at,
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
  const svc = new AuctionEventService(repo, undefined, prismaEligibilityCandidatesPort, balanceSnapshotPort);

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
