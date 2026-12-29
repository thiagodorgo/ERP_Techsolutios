// B-LEG-M06-09 (F1) — T-01 (atomicidade header/items/outbox) e T-10 (pátio/org alheios = 404 com zero escrita)
// sobre PostgreSQL real, com papel NOSUPERUSER NOBYPASSRLS (RLS FORCE de verdade) — ver B-O6R-01.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { issueLotLink } from "../src/modules/auction/auction-lot-link.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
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
  "yards",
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
  const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio", address: "Rua A" } });
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified,
      unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
    tenantId, profileId, yard.id,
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
async function createAttempt(
  repository: PrismaAuctionLotDispatchRepository,
  tenantId: string,
  actorId: string,
  dispatchId: string,
  resend: boolean,
) {
  const now = new Date();
  const downloadId = randomUUID();
  const confirmId = randomUUID();
  const [download, confirm] = await Promise.all([
    issueLotLink({ tenantId, tokenId: downloadId, kind: "DOWNLOAD", now }),
    issueLotLink({ tenantId, tokenId: confirmId, kind: "CONFIRM", now }),
  ]);
  return repository.createSendAttempt({
    tenantId, dispatchId, actorId, senderEmail: "leilao@test.invalid", ccEmails: [], subject: "Lote",
    downloadToken: { id: downloadId, hash: download.nonceHash, expiresAt: download.expiresAt },
    confirmToken: { id: confirmId, hash: confirm.nonceHash, expiresAt: confirm.expiresAt },
    resend,
  });
}

function job(tenantId: string, attemptId: string) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), name: "auction.lot-dispatch.send" as const, payload: { attempt_id: attemptId },
    status: "processing" as const, attempts: 1, maxAttempts: 3, backoffMs: 1000,
    tenantId, correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
  };
}

for (const withdrawn of ["001", "002"]) test(`retirada do item ${withdrawn} bloqueia envio e revoga ambos os links`, async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await createOrgWithUser(admin, { name: "Org envio", slug: `envio-${randomUUID()}`, email: `envio-${randomUUID()}@test.invalid`, password: "P@ssw0rd-test" });
    orgs.push(org);
    const eventId = await seedEvent(admin, org.tenantId, org.userId, null, "Leilão");
    const profile = await seedProfile(admin, org.tenantId);
    for (const number of ["001", "002"]) {
      const process = await seedProcess(admin, org.tenantId, profile);
      await seedLot(admin, org.tenantId, eventId, process, org.userId, number);
    }
    const auctioneer = await seedAuctioneer(admin, org.tenantId, org.userId, "Leiloeiro", "leiloeiro@test.invalid");
    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    const service = new AuctionLotDispatchService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const dispatch = await service.create({ tenantId: org.tenantId, userId: org.userId }, eventId, { auctioneer_id: auctioneer });
    await withTenantRls(role.client, org.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE auction_lot_dispatches SET status='READY',artifact_ref='opaque.zip' WHERE tenant_id=${org.tenantId}::uuid AND id=${dispatch.id}::uuid`;
    });
    const attempt = await createAttempt(repository, org.tenantId, org.userId, dispatch.id, false);
    await withTenantRls(role.client, org.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE auction_lots SET withdrawn_at=now() WHERE tenant_id=${org.tenantId}::uuid AND event_id=${eventId}::uuid AND lot_number=${withdrawn}`;
    });
    const mailer = new FakeAuctionLotMailer();
    const handler = createAuctionLotDispatchSendJobHandler({ client: role.client, mailer });
    await handler({ attempt_id: attempt.attemptId }, job(org.tenantId, attempt.attemptId));
    assert.equal(mailer.messages.length, 0);
    const rows = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRaw<Array<{ dispatch_status: string; attempt_status: string; error_code: string; active_tokens: number }>>`
      SELECT d.status AS dispatch_status,a.status AS attempt_status,a.error_code,
        (SELECT count(*)::int FROM auction_lot_dispatch_tokens t WHERE t.tenant_id=d.tenant_id AND t.attempt_id=a.id AND t.revoked_at IS NULL) AS active_tokens
      FROM auction_lot_dispatches d JOIN auction_lot_dispatch_attempts a ON a.tenant_id=d.tenant_id AND a.dispatch_id=d.id
      WHERE d.tenant_id=${org.tenantId}::uuid AND a.id=${attempt.attemptId}::uuid`);
    assert.deepEqual(rows[0], { dispatch_status: "FAILED", attempt_status: "FAILED", error_code: "lot_changed_before_send", active_tokens: 0 });
    await assert.doesNotReject(() => handler({ attempt_id: attempt.attemptId }, job(org.tenantId, attempt.attemptId)));
    assert.equal(mailer.messages.length, 0);
    const replay = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRaw<Array<{ status: string; active: number }>>`
      SELECT a.status, count(t.id) FILTER (WHERE t.revoked_at IS NULL)::int AS active
      FROM auction_lot_dispatch_attempts a JOIN auction_lot_dispatch_tokens t ON t.attempt_id=a.id AND t.tenant_id=a.tenant_id
      WHERE a.tenant_id=${org.tenantId}::uuid AND a.id=${attempt.attemptId}::uuid GROUP BY a.status`);
    assert.deepEqual(replay, [{ status: "FAILED", active: 0 }]);
    assert.equal(mailer.messages.length, 0);
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((o) => o.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((o) => o.tenantId));
    await admin.$disconnect();
  }
});
