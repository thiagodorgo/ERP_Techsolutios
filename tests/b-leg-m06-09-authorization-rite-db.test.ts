import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaAuctionRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { PrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { PrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("T-RITO requer DATABASE_URL de teste");
const client = createPrismaClient(url);
after(() => client.$disconnect());

const eventName = "Leilão de veículos recolhidos";
const activeLotConflict = { statusCode: 409, reason: "release_active_auction_lot", message: new RegExp(eventName) };

async function fixture(tx: Prisma.TransactionClient) {
  const tenant = await tx.tenant.create({
    data: { name: "Organização de teste", slug: `m0609-${randomUUID()}`, modules: ["patios"] },
  });
  const tenantId = tenant.id;
  await setTenantRlsContext(tx, tenantId);
  const actor = await tx.user.create({
    data: { tenant_id: tenantId, name: "Gestor do pátio", email: `${randomUUID()}@m0609.test`, status: "active" },
  });
  const actorId = actor.id;
  await tx.userAccessScope.create({
    data: { tenant_id: tenantId, user_id: actorId, scope_type: "ORGANIZATION", created_by: actorId, updated_by: actorId },
  });
  const yard = await tx.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio", address: "Rua Um", timezone: "America/Sao_Paulo" },
  });
  const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
    VALUES (${tenantId}::uuid, 'Perfil de teste', 'PRIVATE') RETURNING id`;
  const occurredAt = new Date();
  const enteredAt = new Date(occurredAt.getTime() - 60_000);
  // O gatilho existente copia os campos de regime do perfil na inserção.
  const [process] = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes
      (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
    VALUES
      (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Sem placa', 'ACTIVE_CUSTODY', ${enteredAt})
    RETURNING id`;
  const processId = process.id;
  const where = { tenant_id: tenantId, process_id: processId };
  const auction = new PrismaAuctionRepository(tx);
  const impound = new PrismaImpoundRepository(tx);
  const release = new PrismaReleaseRepository(tx);
  const common = { tenantId, processId, actorId, occurredAt, expectedFrom: "ACTIVE_CUSTODY" } as const;
  const party = await tx.party.create({
    data: { tenant_id: tenantId, kind: "PERSON", display_name: "Quem Retira", document_type: "NONE" },
  });
  const recipient = {
    recipientName: party.display_name, recipientPartyId: party.id, recipientRelationship: "THIRD_PARTY" as const,
    recipientRegistration: {
      partyId: party.id, processId, source: "release",
      snapshot: {
        displayName: party.display_name, documentType: "NONE" as const, documents: [], contacts: [],
        authorization: "AUT-TESTE", recordedAt: occurredAt.toISOString(),
      },
    },
    recipientPhone: "11987654321", recipientStreet: "Rua Um",
    recipientNumber: "1", recipientCity: "Cidade", recipientState: "SP",
  };
  const snapshot = async () => ({
    process: await tx.impoundProcess.findFirst({ where: { id: processId, tenant_id: tenantId } }),
    releases: await tx.impoundRelease.findMany({ where }),
    recipientRoles: await tx.processPartyRole.findMany({ where }),
    custodyEvents: await tx.custodyEvent.count({ where }),
    outbox: await tx.impoundOutboxEvent.count({ where }),
    presentations: await tx.impoundPresentation.count({ where }),
    charges: await tx.processCharge.count({ where }),
    lots: await tx.auctionLot.findMany({ where }),
  });

  return {
    snapshot,
    readBinding: () => impound.findActiveAuctionLot(tenantId, processId),
    addLot: async (status: "DRAFT" | "CANCELLED" = "DRAFT") => {
      const event = await tx.auctionEvent.create({
        data: {
          tenant_id: tenantId, name: eventName, auction_on: new Date("2020-01-03T00:00:00Z"),
          status, client_action_id: randomUUID(), created_by: actorId, updated_by: actorId,
          ...(status === "CANCELLED" ? { cancelled_at: occurredAt, cancelled_by: actorId, cancelled_reason: "Cancelado" } : {}),
        },
      });
      return tx.auctionLot.create({
        data: { ...where, event_id: event.id, status: "PLANNED", created_by: actorId, updated_by: actorId },
      });
    },
    withdraw: (lot: { event_id: string; id: string }) => auction.withdrawLotAtomic({
      ...common, eventId: lot.event_id, lotId: lot.id, expectedProcessStatus: "ACTIVE_CUSTODY",
      reason: "Autorização de restituição",
    }),
    start: () => release.startReleaseAtomic({
      ...common, ...recipient, kind: "STANDARD", requirements: [],
      chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: occurredAt },
    }),
    startRepair: () => release.startForRepairDossier({
      ...common, ...recipient, expectedStatus: "ACTIVE_CUSTODY",
      repairDeadline: new Date(occurredAt.getTime() + 86_400_000),
    }),
    approveRepair: (releaseId: string) => tx.impoundRelease.update({
      where: { id: releaseId },
      data: { status: "AUTHORIZED", authority_approved_at: occurredAt, authority_approved_by: actorId },
    }),
    exitRepair: (releaseId: string) => release.exitForRepairAtomic({ ...common, releaseId }),
  };
}

// Mantém CHECKs, FKs e gatilhos ativos em todos os casos. O rollback descarta apenas a fixture desta transação.
const discardFixture = new Error("Descartar a fixture T-RITO");
async function withFixture(run: (ctx: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  await assert.rejects(
    client.$transaction(async (tx) => {
      await run(await fixture(tx));
      throw discardFixture;
    }, { timeout: 30_000 }),
    (error) => error === discardFixture,
  );
}

for (const operation of ["start", "startRepair"] as const) {
  test(`T-RITO DB ${operation}: repositório recusa lote ativo antes de gravar`, async () => {
    await withFixture(async (ctx) => {
      const lot = await ctx.addLot();
      const before = await ctx.snapshot();
      assert.deepEqual(await ctx.readBinding(), { id: lot.event_id, name: eventName, lotId: lot.id });
      await assert.rejects(ctx[operation](), activeLotConflict);
      assert.deepEqual(await ctx.snapshot(), before);

      assert.ok((await ctx.withdraw(lot)).withdrawnAt);
      assert.equal(await ctx.readBinding(), null);
      assert.equal((await ctx[operation]()).release.kind, operation === "start" ? "STANDARD" : "FOR_REPAIR");
      assert.deepEqual((await ctx.snapshot()).recipientRoles.map((role) => role.role), ["RECIPIENT"]);
    });
  });
}

test("T-RITO DB saída para reparo: lote ativo impede a saída de dossiê já aprovado", async () => {
  await withFixture(async (ctx) => {
    const { release } = await ctx.startRepair();
    await ctx.approveRepair(release.id);
    const lot = await ctx.addLot();
    const before = await ctx.snapshot();

    await assert.rejects(ctx.exitRepair(release.id), activeLotConflict);
    assert.deepEqual(await ctx.snapshot(), before);

    await ctx.withdraw(lot);
    await ctx.exitRepair(release.id);
    assert.equal((await ctx.snapshot()).process?.status, "RELEASED_FOR_REPAIR");
  });
});

test("T-RITO DB evento cancelado: lote PLANNED remanescente não impede a abertura", async () => {
  await withFixture(async (ctx) => {
    await ctx.addLot("CANCELLED");
    assert.equal(await ctx.readBinding(), null);
    assert.equal((await ctx.start()).release.status, "IN_PROGRESS");
  });
});
