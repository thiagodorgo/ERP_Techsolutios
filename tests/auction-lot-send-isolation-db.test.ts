import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type OrgFixture } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auction lot isolation db requer DATABASE_URL");

test("envio e links isolados entre organizações e pátios", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const orgA = await organization(admin, "iso-a");
    const orgB = await organization(admin, "iso-b");
    const orgC = await organization(admin, "iso-c");
    orgs.push(orgA, orgB, orgC);
    const branchA1 = await branch(admin, orgA.tenantId, "A1");
    const branchA2 = await branch(admin, orgA.tenantId, "A2");
    const eventId = await event(admin, orgA, branchA1);
    const auctioneerId = await auctioneer(admin, orgA);
    const dispatchId = await dispatch(admin, orgA, branchA1, eventId, auctioneerId);

    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    const branchA2Reader = { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchA2 }] };
    const service = new AuctionLotDispatchService(repository, branchA2Reader, {
      providerAvailable: true, senderDomain: "test.invalid", portalBaseUrl: "https://portal.test.invalid",
    });
    const before = await counts(role.client, orgA.tenantId, dispatchId);

    await assert.rejects(
      () => service.send({ tenantId: orgA.tenantId, userId: orgA.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () => service.send({ tenantId: orgB.tenantId, userId: orgB.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () => service.send({ tenantId: orgC.tenantId, userId: orgC.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    assert.deepEqual(await counts(role.client, orgA.tenantId, dispatchId), before, "404 não pode criar tentativa, token ou outbox");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((org) => org.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((org) => org.tenantId));
    await admin.$disconnect();
  }
});

async function organization(admin: PrismaClient, prefix: string): Promise<OrgFixture> {
  const suffix = randomUUID().slice(0, 8);
  return createOrgWithUser(admin, {
    name: `Org ${prefix} ${suffix}`, slug: `${prefix}-${suffix}`,
    email: `${prefix}-${suffix}@test.invalid`, password: "P@ssw0rd-isolation",
  });
}

async function branch(admin: PrismaClient, tenantId: string, code: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3) RETURNING id`, tenantId, `Pátio ${code}`, `${code}-${randomUUID().slice(0, 6)}`,
  );
  return rows[0].id;
}

async function event(admin: PrismaClient, org: OrgFixture, branchId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_events (tenant_id,branch_id,name,auction_on,status,version,client_action_id,created_by,updated_by)
     VALUES ($1::uuid,$2::uuid,'Isolamento',now()+interval '1 day','DRAFT',1,gen_random_uuid(),$3::uuid,$3::uuid) RETURNING id`,
    org.tenantId, branchId, org.userId,
  );
  return rows[0].id;
}

async function auctioneer(admin: PrismaClient, org: OrgFixture): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO official_auctioneers (tenant_id,name,email,created_by,updated_by)
     VALUES ($1::uuid,'Leiloeiro','leiloeiro@test.invalid',$2::uuid,$2::uuid) RETURNING id`, org.tenantId, org.userId,
  );
  return rows[0].id;
}

async function dispatch(admin: PrismaClient, org: OrgFixture, branchId: string, eventId: string, auctioneerId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_lot_dispatches
       (tenant_id,branch_id,event_id,auctioneer_id,recipient_email,status,artifact_ref,created_by,updated_by)
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'leiloeiro@test.invalid','READY','opaque/v1.zip',$5::uuid,$5::uuid) RETURNING id`,
    org.tenantId, branchId, eventId, auctioneerId, org.userId,
  );
  return rows[0].id;
}

async function counts(client: PrismaClient, tenantId: string, dispatchId: string): Promise<{ attempts: number; tokens: number; outboxes: number }> {
  return withTenantRls(client, tenantId, async (tx) => {
    const [attempts, tokens, outboxes] = await Promise.all([
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_attempts WHERE dispatch_id=$1::uuid`, dispatchId),
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_tokens WHERE dispatch_id=$1::uuid`, dispatchId),
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_outboxes WHERE dispatch_id=$1::uuid`, dispatchId),
    ]);
    return { attempts: attempts[0].n, tokens: tokens[0].n, outboxes: outboxes[0].n };
  });
}

async function cleanupDomain(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  if (tenantIds.length === 0) return;
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const tenantId of tenantIds) {
      for (const table of ["auction_lot_dispatch_tokens", "auction_lot_dispatch_attempts", "auction_lot_dispatch_outboxes", "auction_lot_dispatches", "official_auctioneers", "auction_events", "branches"] as const) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id=$1::uuid`, tenantId);
      }
    }
  });
}
