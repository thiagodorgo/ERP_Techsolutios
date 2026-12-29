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

// B-LEG-M06-09 (vertical) — a cadeia do servidor que o rito governa, de ponta a ponta: processo
// quitado antes da venda (título pago), lote ativo é detectado e bloqueia a autorização, a retirada
// desbloqueia, a saída para reparo conclui e a lista (eventos + resumo de saída) reflete a cadeia.
// Os ensaios da carga 08 e a impressão (M06-06) pertencem à integração 01–08, fora desta peça.
const url = process.env.DATABASE_URL;
if (!url) throw new Error("T-VERTICAL requer DATABASE_URL de teste");
const client = createPrismaClient(url);
after(() => client.$disconnect());

const eventName = "Leilão de veículos recolhidos";
const activeLotConflict = { statusCode: 409, reason: "release_active_auction_lot", message: new RegExp(eventName) };

async function fixture(tx: Prisma.TransactionClient) {
  const tenant = await tx.tenant.create({
    data: { name: "Organização vertical", slug: `m0609v-${randomUUID()}`, modules: ["patios"] },
  });
  const tenantId = tenant.id;
  await setTenantRlsContext(tx, tenantId);
  const actor = await tx.user.create({
    data: { tenant_id: tenantId, name: "Gestor do pátio", email: `${randomUUID()}@m0609v.test`, status: "active" },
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
      snapshot: { displayName: party.display_name, documentType: "NONE" as const, documents: [], contacts: [], authorization: "AUT-TESTE", recordedAt: occurredAt.toISOString() },
    },
    recipientPhone: "11987654321", recipientStreet: "Rua Um", recipientNumber: "1", recipientCity: "Cidade", recipientState: "SP",
  };
  // Quitado antes da venda: débito financeiro do processo já liquidado (título pago).
  await tx.financialTitle.create({
    data: {
      tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente quitado",
      amount: 150, currency: "BRL", issue_date: enteredAt, due_date: enteredAt, status: "paid", paid_amount: 150, competencia: "2026-12",
    },
  });
  return {
    tenantId, processId, actorId, occurredAt,
    readBinding: () => impound.findActiveAuctionLot(tenantId, processId),
    listExit: () => impound.listEvents(tenantId, processId),
    process: () => tx.impoundProcess.findFirst({ where: { id: processId, tenant_id: tenantId } }),
    addLot: async (status: "DRAFT" | "CANCELLED" = "DRAFT") => {
      const event = await tx.auctionEvent.create({
        data: {
          tenant_id: tenantId, name: eventName, auction_on: new Date("2020-01-03T00:00:00Z"),
          status, client_action_id: randomUUID(), created_by: actorId, updated_by: actorId,
          ...(status === "CANCELLED" ? { cancelled_at: occurredAt, cancelled_by: actorId, cancelled_reason: "Cancelado" } : {}),
        },
      });
      return tx.auctionLot.create({ data: { ...where, event_id: event.id, status: "PLANNED", created_by: actorId, updated_by: actorId } });
    },
    withdraw: (lot: { event_id: string; id: string }) => auction.withdrawLotAtomic({
      ...common, eventId: lot.event_id, lotId: lot.id, expectedProcessStatus: "ACTIVE_CUSTODY", reason: "Autorização de restituição",
    }),
    start: () => release.startReleaseAtomic({
      ...common, ...recipient, kind: "STANDARD", requirements: [], chargeBasis: { expectedDailyCount: 0, enteredAt, frozenAt: occurredAt },
    }),
    startRepair: () => release.startForRepairDossier({
      ...common, ...recipient, expectedStatus: "ACTIVE_CUSTODY", repairDeadline: new Date(occurredAt.getTime() + 86_400_000),
    }),
    approveRepair: (releaseId: string) => tx.impoundRelease.update({
      where: { id: releaseId },
      data: { status: "AUTHORIZED", authority_approved_at: occurredAt, authority_approved_by: actorId },
    }),
    exitRepair: (releaseId: string) => release.exitForRepairAtomic({ ...common, releaseId }),
  };
}

const discardFixture = new Error("Descartar a fixture T-VERTICAL");
async function withFixture(run: (ctx: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  await assert.rejects(
    client.$transaction(async (tx) => { await run(await fixture(tx)); throw discardFixture; }, { timeout: 30_000 }),
    (error) => error === discardFixture,
  );
}

test("T-VERTICAL quitado pré-venda: lote ativo bloqueia, retirada desbloqueia, saída para reparo conclui e lista reflete a cadeia", async () => {
  await withFixture(async (ctx) => {
    const lot = await ctx.addLot();
    assert.ok((await ctx.readBinding())?.lotId, "lote ativo é detectado");

    // Autorização (comum e reparo) bloqueada por lote ativo.
    await assert.rejects(ctx.start(), activeLotConflict);
    await assert.rejects(ctx.startRepair(), activeLotConflict);

    // Retirada autorizada pelo comando existente desbloqueia o rito.
    assert.ok((await ctx.withdraw(lot)).withdrawnAt);
    assert.equal(await ctx.readBinding(), null);

    // Autorização + saída para reparo.
    const { release } = await ctx.startRepair();
    await ctx.approveRepair(release.id);
    await ctx.exitRepair(release.id);

    const process = await ctx.process();
    assert.equal(process?.status, "RELEASED_FOR_REPAIR");
    assert.equal(await ctx.readBinding(), null, "não há lote ativo após a retirada");

    // Lista: a cadeia de saída é observável nos eventos.
    const events = await ctx.listExit();
    assert.ok(events.length > 0, "a lista de eventos do processo reflete a cadeia");
  });
});