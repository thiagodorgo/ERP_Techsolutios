import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaAuctionRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("T-N7-DB · retirar a concessão após o portão recusa a retirada do lote e a devolução sem gravar", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do banco descartável é obrigatória");
  const admin = createPrismaClient(url);
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    const tag = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Leilão N7", slug: `leilao-n7-${tag}`, modules: ["patios"] } });
    const tenantId = tenant.id;
    const fixture = await withTenantRls(admin, tenantId, async (tx) => {
      const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Ator N7", email: `${tag}@example.invalid`, status: "active" } });
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: tag.slice(0, 8) } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Rua de teste" } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil N7", scope: "PUBLIC_AGREEMENT" } });
      const [process] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, yard_id, status, entered_at, origin_authority, vehicle_unidentified, unidentified_reason)
        VALUES
          (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'LOTTED', now(), 'Autoridade N7', true, 'Veículo de teste')
        RETURNING id
      `;
      assert.ok(process);
      const event = await tx.auctionEvent.create({ data: {
        tenant_id: tenantId, branch_id: branch.id, name: "Certame N7", auction_on: new Date(), client_action_id: randomUUID(),
        created_by: user.id, updated_by: user.id,
      } });
      const lot = await tx.auctionLot.create({ data: {
        tenant_id: tenantId, event_id: event.id, process_id: process.id, classification: "CONSERVED",
        created_by: user.id, updated_by: user.id,
      } });
      await tx.auctionEdict.create({ data: {
        tenant_id: tenantId, event_id: event.id, process_id: process.id, round_number: 1, status: "LOTTED",
      } });
      await tx.impoundDailySuspension.create({ data: {
        tenant_id: tenantId, process_id: process.id, started_at: new Date(), reason: "AUCTION",
      } });
      return { userId: user.id, processId: process.id, eventId: event.id, lotId: lot.id };
    });
    const { userId, processId, eventId, lotId } = fixture;
    const actor = { tenantId, userId, roles: [], permissions: ["auction:reclaim"] };
    const grant = () => withTenantRls(admin, tenantId, (tx) => tx.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
    }));
    let revocations = 0;
    const revoke = async () => {
      const removed = await withTenantRls(admin, tenantId, (tx) => tx.userAccessScope.deleteMany({
        where: { tenant_id: tenantId, user_id: userId },
      }));
      assert.equal(removed.count, 1);
      revocations += 1;
    };
    const snapshot = () => withTenantRls(admin, tenantId, async (tx) => ({
      process: await tx.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, id: processId } }),
      lot: await tx.auctionLot.findFirstOrThrow({ where: { tenant_id: tenantId, id: lotId } }),
      edicts: await tx.auctionEdict.findMany({ where: { tenant_id: tenantId, process_id: processId }, orderBy: { id: "asc" } }),
      custody: await tx.custodyEvent.findMany({ where: { tenant_id: tenantId, process_id: processId }, orderBy: { id: "asc" } }),
      suspensions: await tx.impoundDailySuspension.findMany({ where: { tenant_id: tenantId, process_id: processId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    }));
    role = await createEphemeralRole(admin, url);
    const client = role.client;
    const impound = new RlsPrismaImpoundRepository(client);
    const reader = new RlsUserAccessScopeRepository(client);
    const unused = async (): Promise<never> => { throw new Error("unused auction port"); };
    const buildService = (repo: RlsPrismaAuctionRepository) => new AuctionService(
      repo, impound, unused, unused, unused, unused, unused, unused, unused, unused, undefined, reader,
    );
    const body = { reason: "Veículo reclamado", custody_seq: 0 };
    const before = await snapshot();

    await grant();
    const reclaimRepo = new RlsPrismaAuctionRepository(client);
    const reclaim = reclaimRepo.reclaimAtomic.bind(reclaimRepo);
    reclaimRepo.reclaimAtomic = async (input) => {
      await revoke();
      return reclaim(input);
    };
    await assert.rejects(buildService(reclaimRepo).reclaim(actor, processId, body), {
      statusCode: 404, code: "AUCTION_PROCESS_NOT_FOUND", reason: "process_not_found",
    });
    assert.equal(revocations, 1, "o portão de serviço deixou chegar à transação de devolução");
    assert.deepEqual(await snapshot(), before);

    await grant();
    const withdrawRepo = new RlsPrismaAuctionRepository(client);
    const withdraw = withdrawRepo.withdrawLotAtomic.bind(withdrawRepo);
    withdrawRepo.withdrawLotAtomic = async (input) => {
      await revoke();
      return withdraw(input);
    };
    await assert.rejects(buildService(withdrawRepo).withdrawLot(actor, eventId, lotId, body), {
      statusCode: 404, code: "AUCTION_LOT_NOT_FOUND", reason: "lot_not_found",
    });
    assert.equal(revocations, 2, "o portão de serviço deixou chegar à transação de retirada");
    assert.deepEqual(await snapshot(), before);
  } finally {
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});
