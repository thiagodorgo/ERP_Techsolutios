// B-LEG-M06-09 (F1) — T-01 (atomicidade header/items/outbox) e T-10 (pátio/org alheios = 404 com zero escrita)
// sobre PostgreSQL real, com papel NOSUPERUSER NOBYPASSRLS (RLS FORCE de verdade) — ver B-O6R-01.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import {
  cleanupIdentityFixture,
  createEphemeralRole,
  createOrgWithUser,
  type OrgFixture,
} from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auction-lot-dispatch-db requer DATABASE_URL");

const DOMAIN_TABLES = [
  "auction_lot_dispatch_items",
  "auction_lot_dispatch_outboxes",
  "auction_lot_dispatch_tokens",
  "auction_lot_dispatch_attempts",
  "auction_lot_dispatches",
  "auction_lots",
  "official_auctioneers",
  "auction_events",
  "impound_processes",
  "jurisdiction_profiles",
  "branches",
] as const;

async function cleanupDomain(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  if (tenantIds.length === 0) return;
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const tenantId of tenantIds) {
      for (const table of DOMAIN_TABLES) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
      }
    }
  });
}

type Counts = { dispatches: number; items: number; outboxes: number };

async function dispatchCounts(client: PrismaClient, tenantId: string, eventId: string): Promise<Counts> {
  return withTenantRls(client, tenantId, async (tx) => {
    const dispatches = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatches WHERE event_id = $1::uuid`,
      eventId,
    );
    const items = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatch_items i
        JOIN auction_lot_dispatches d ON d.id = i.dispatch_id
       WHERE d.event_id = $1::uuid`,
      eventId,
    );
    const outboxes = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM auction_lot_dispatch_outboxes o
        JOIN auction_lot_dispatches d ON d.id = o.dispatch_id
       WHERE d.event_id = $1::uuid`,
      eventId,
    );
    return {
      dispatches: dispatches[0]?.n ?? 0,
      items: items[0]?.n ?? 0,
      outboxes: outboxes[0]?.n ?? 0,
    };
  });
}

async function seedBranch(admin: PrismaClient, tenantId: string, code: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id`,
    tenantId, `Filial ${code}`, code,
  );
  return rows[0].id;
}

async function seedProfile(admin: PrismaClient, tenantId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id`,
    tenantId, `Perfil ${randomUUID().slice(0, 8)}`,
  );
  return rows[0].id;
}

async function seedProcess(admin: PrismaClient, tenantId: string, profileId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
      unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
     VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
    tenantId, profileId,
  );
  return rows[0].id;
}

async function seedEvent(admin: PrismaClient, tenantId: string, userId: string, branchId: string | null, name: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3, now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $4::uuid, $4::uuid) RETURNING id`,
    tenantId, branchId, name, userId,
  );
  return rows[0].id;
}

async function seedAuctioneer(admin: PrismaClient, tenantId: string, userId: string, name: string, email: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO official_auctioneers (tenant_id, name, email, created_by, updated_by)
     VALUES ($1::uuid, $2, $3, $4::uuid, $4::uuid) RETURNING id`,
    tenantId, name, email, userId,
  );
  return rows[0].id;
}

async function seedLot(admin: PrismaClient, tenantId: string, eventId: string, processId: string, userId: string, lotNumber: string): Promise<void> {
  await admin.$executeRawUnsafe(
    `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, lot_number, created_by, updated_by)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4, $5::uuid, $5::uuid)`,
    tenantId, eventId, processId, lotNumber, userId,
  );
}

test("B-LEG-M06-09 T-01 · criar dispatch é atômico; segundo dispatch do mesmo par deixa zero linha nova", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, {
      name: "Org T-01", slug: `b-m06-09-t01-${randomUUID().slice(0, 8)}`,
      email: `t01-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T01",
    });
    orgs.push(org);

    const eventId = await seedEvent(admin, org.tenantId, org.userId, null, "Leilão T-01");
    const profileId = await seedProfile(admin, org.tenantId);
    const processId = await seedProcess(admin, org.tenantId, profileId);
    await seedLot(admin, org.tenantId, eventId, processId, org.userId, "0001");
    const auctioneerId = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro T-01", "leiloeiro-t01@test.invalid");

    const repo = new PrismaAuctionLotDispatchRepository(role.client);
    const input = {
      tenantId: org.tenantId,
      branchId: null as string | null,
      eventId,
      auctioneerId,
      recipientEmail: "leiloeiro-t01@test.invalid",
      actorId: org.userId,
    };

    const first = await repo.createDispatch(input);
    assert.ok(first.id, "primeiro dispatch cria o cabeçalho");

    const count1 = await dispatchCounts(role.client, org.tenantId, eventId);
    assert.deepEqual(count1, { dispatches: 1, items: 1, outboxes: 1 }, "1 cabeçalho + 1 item + 1 outbox");

    // CA-01: mesmo par (evento, leiloeiro) repete o idempotency_key do outbox → único → falha e
    // a transação inteira volta: ZERO linha nova de header/item/outbox.
    await assert.rejects(
      () => repo.createDispatch(input),
      (error: unknown) => {
        const message = String((error as { message?: string }).message ?? error);
        return message.includes("P2002") || message.includes("unique") || message.includes("duplicate") || message.includes("Unique");
      },
      "segundo dispatch do mesmo par deve violar a unicidade do outbox",
    );

    const count2 = await dispatchCounts(role.client, org.tenantId, eventId);
    assert.deepEqual(count2, { dispatches: 1, items: 1, outboxes: 1 }, "após a falha, zero linha nova");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});

test("B-LEG-M06-09 T-10 · pátio alheio e organização alheia respondem 404 sem escrita", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const orgA = await createOrgWithUser(admin, {
      name: "Org A T-10", slug: `b-m06-09-t10a-${randomUUID().slice(0, 8)}`,
      email: `t10a-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T10",
    });
    const orgB = await createOrgWithUser(admin, {
      name: "Org B T-10", slug: `b-m06-09-t10b-${randomUUID().slice(0, 8)}`,
      email: `t10b-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-T10",
    });
    orgs.push(orgA, orgB);

    const branchX = await seedBranch(admin, orgA.tenantId, "X");
    const branchY = await seedBranch(admin, orgA.tenantId, "Y");
    const eventX = await seedEvent(admin, orgA.tenantId, orgA.userId, branchX, "Leilão pátio X");
    const auctioneerA = await seedAuctioneer(admin, orgA.tenantId, orgA.userId, "Leiloeiro A", "a-t10@test.invalid");

    const repo = new PrismaAuctionLotDispatchRepository(role.client);

    // Ator com escopo operacional restrito ao pátio Y: o evento vive no pátio X.
    const fakeReader = {
      async listByUserForTenant() {
        return [{ scope_type: "BRANCH", branch_id: branchY }];
      },
    };
    const service = new AuctionLotDispatchService(repo, fakeReader);

    const actorA = { tenantId: orgA.tenantId, userId: orgA.userId };

    await assert.rejects(
      () => service.create(actorA, eventX, { auctioneer_id: auctioneerA }),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
      "pátio alheio (ator no pátio Y, evento no pátio X) deve responder 404",
    );

    await assert.rejects(
      () => service.create({ tenantId: orgB.tenantId, userId: orgB.userId }, eventX, { auctioneer_id: auctioneerA }),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
      "organização alheia (evento da org A acessado pela org B) deve responder 404",
    );

    const after = await dispatchCounts(role.client, orgA.tenantId, eventX);
    assert.deepEqual(after, { dispatches: 0, items: 0, outboxes: 0 }, "zero escrita após os 404");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});