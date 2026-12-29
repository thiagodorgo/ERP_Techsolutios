import { randomUUID } from "node:crypto";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { PrismaAuctionLotDispatchRepository } from "../../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { cleanupIdentityFixture, createOrgWithUser } from "./auth-identity-fixture.js";

async function makeAuctionPackageFixture(client: ReturnType<typeof createPrismaClient>, org: Awaited<ReturnType<typeof createOrgWithUser>>) {
  const { tenantId, userId } = org;
  const actor = { tenant_id: tenantId, created_by: userId, updated_by: userId };
  const [event] = await client.$queryRaw<Array<{ id: string }>>`
    INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
    VALUES (${tenantId}::uuid, 'Leilão', CURRENT_DATE, 'DRAFT', 1, gen_random_uuid(), ${userId}::uuid, ${userId}::uuid)
    RETURNING id::text`;
  const [profile] = await client.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
    VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`;
  await client.$executeRaw`
    INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
    VALUES (${tenantId}::uuid,${userId}::uuid,'ORGANIZATION',${userId}::uuid,${userId}::uuid)
    ON CONFLICT DO NOTHING`;
  return {
    client, org, eventId: event.id,
    repository: new PrismaAuctionLotDispatchRepository(client),
    async addLot(lotNumber: string | null) {
      const [process] = await client.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, status, entered_at, custody_seq_head,
          vehicle_plate, vehicle_brand, vehicle_model, vehicle_color, vehicle_chassis, vehicle_renavam)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade', 'ACTIVE_CUSTODY', now(), 0,
          'ABC1D23','Marca','Modelo','Cinza','9BWZZZ377VT004251','00123456789')
        RETURNING id::text`;
      return client.auctionLot.create({ data: { ...actor, event_id: event.id, process_id: process.id, lot_number: lotNumber } });
    },
    async addAuctioneer() {
      const [auctioneer] = await client.$queryRaw<Array<{ id: string }>>`
        INSERT INTO official_auctioneers (tenant_id, name, email, created_by, updated_by)
        VALUES (${tenantId}::uuid, 'Leiloeiro', ${`leilao-${randomUUID()}@test.invalid`}, ${userId}::uuid, ${userId}::uuid)
        RETURNING id::text`;
      return auctioneer.id;
    },
  };
}

export async function withAuctionPackageFixture(work: (fixture: Awaited<ReturnType<typeof makeAuctionPackageFixture>>) => Promise<void>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Os testes do pacote requerem DATABASE_URL");
  const client = createPrismaClient(url);
  let org: Awaited<ReturnType<typeof createOrgWithUser>> | undefined;
  try {
    const slug = `l3-${randomUUID().slice(0, 12)}`;
    org = await createOrgWithUser(client, { name: "Leilão L3", slug, email: `${slug}@test.invalid`, password: "P@ssw0rd-fixture" });
    await work(await makeAuctionPackageFixture(client, org));
  } finally {
    try {
      if (org) {
        const tenantId = org.tenantId;
        await client.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
          await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
          await tx.historicalAttachment.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLotDispatchOutbox.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLotDispatchToken.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLotDispatchAttempt.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLotDispatchItem.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLotDispatch.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionLot.deleteMany({ where: { tenant_id: tenantId } });
          await tx.officialAuctioneer.deleteMany({ where: { tenant_id: tenantId } });
          await tx.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
          await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
          await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
          await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
          await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
        });
        await cleanupIdentityFixture(client, [tenantId]);
      }
    } finally {
      await client.$disconnect();
    }
  }
}
