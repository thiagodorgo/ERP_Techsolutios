import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createPrismaSettledLotNotifier } from "../src/modules/auction/auction-settled-notice.js";
import { RlsPrismaNotificationRepository } from "../src/modules/notifications/notification-prisma.repository.js";
import { NotificationService } from "../src/modules/notifications/notification.service.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("n8-aviso-lote-quitado-db requer DATABASE_URL");

async function seed(admin: PrismaClient, tenantId: string) {
  const email = `remetente-${tenantId}@test.invalid`;
  return withTenantRls(admin, tenantId, async (tx) => {
    const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Remetente", email, status: "active" } });
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "FIL" } });
    const yard = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio", address: "Rua de teste" },
    });
    await tx.userAccessScope.create({
      data: {
        tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: yard.id,
        created_by: user.id, updated_by: user.id,
      },
    });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    return { tenantId, userId: user.id, branchId: branch.id, yardId: yard.id, profileId: profile.id };
  });
}

type Fixture = Awaited<ReturnType<typeof seed>>;

async function addLot(tx: Prisma.TransactionClient, fixture: Fixture, plate: string) {
  const { tenantId, userId, branchId, yardId, profileId } = fixture;
  const [process] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO impound_processes
      (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, status, entered_at)
    VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid, ${branchId}::uuid, 'Autoridade', ${plate}, 'ACTIVE_CUSTODY', now())
    RETURNING id
  `;
  const author = { tenant_id: tenantId, created_by: userId, updated_by: userId };
  const event = await tx.auctionEvent.create({
    data: { ...author, branch_id: branchId, name: "Leilão", auction_on: new Date(), client_action_id: randomUUID() },
  });
  const lot = await tx.auctionLot.create({
    data: {
      ...author, event_id: event.id, process_id: process.id, lot_number: "12",
      withdrawn_at: new Date(), withdraw_reason: "owner_settled_before_auction", withdrawn_by: userId,
    },
  });
  return { ...fixture, lotId: lot.id, eventId: event.id };
}

async function addDispatch(tx: Prisma.TransactionClient, fixture: Awaited<ReturnType<typeof addLot>>, status: string) {
  const recipientEmail = `leiloeiro-${randomUUID()}@test.invalid`;
  const auctioneer = await tx.officialAuctioneer.create({
    data: {
      tenant_id: fixture.tenantId, name: "Leiloeiro", email: recipientEmail,
      created_by: fixture.userId, updated_by: fixture.userId,
    },
  });
  const dispatch = await tx.auctionLotDispatch.create({
    data: {
      tenant_id: fixture.tenantId, event_id: fixture.eventId, branch_id: fixture.branchId, auctioneer_id: auctioneer.id,
      recipient_email: recipientEmail, status, created_by: fixture.userId, updated_by: fixture.userId,
    },
  });
  await tx.auctionLotDispatchItem.create({
    data: { tenant_id: fixture.tenantId, dispatch_id: dispatch.id, lot_id: fixture.lotId },
  });
  return dispatch.id;
}

test("T-DB-01 entregas do próprio tenant chegam ao remetente ativo com pátio; falhas e outros tenants ficam de fora", async () => {
  const admin = createPrismaClient(connectionString!);
  const tenantIds: string[] = [];
  try {
    for (const name of ["Org A", "Org B"]) {
      const tenant = await admin.tenant.create({ data: { name, slug: `aviso-${randomUUID()}` } });
      tenantIds.push(tenant.id);
    }
    const a = await seed(admin, tenantIds[0]);
    const b = await seed(admin, tenantIds[1]);
    const lots = await withTenantRls(admin, a.tenantId, async (tx) => {
      // Cada leilão pode ter um único despacho ativo. As tentativas são do próprio despacho.
      const sent = await addLot(tx, a, "ABC1D23");
      const confirmed = await addLot(tx, a, "ABC2D23");
      const failed = await addLot(tx, a, "ABC3D23");
      const ready = await addLot(tx, a, "ABC4D23");
      const resent = await addLot(tx, a, "ABC5D23");
      await addDispatch(tx, sent, "SENT");
      await addDispatch(tx, confirmed, "CONFIRMED");
      await addDispatch(tx, failed, "FAILED");
      await addDispatch(tx, ready, "READY");
      const resentId = await addDispatch(tx, resent, "FAILED");
      await tx.auctionLotDispatchAttempt.create({
        data: { tenant_id: a.tenantId, dispatch_id: resentId, status: "SENT", completed_at: new Date() },
      });
      return { sent, confirmed, failed, ready, resent };
    });
    const foreignLot = await withTenantRls(admin, b.tenantId, async (tx) => {
      const lot = await addLot(tx, b, "DEF4G56");
      await addDispatch(tx, lot, "SENT");
      return lot;
    });

    const notifications = new NotificationService(new RlsPrismaNotificationRepository(admin));
    const warnings: string[] = [];
    const warningSources: Array<{ lotId: unknown; message: string; phase: unknown; codes: unknown }> = [];
    const notify = createPrismaSettledLotNotifier(admin, async () => notifications, ({ lotId, phase, codes }, message) => {
      warnings.push(message);
      warningSources.push({ lotId, message, phase, codes });
    });
    const inbox = (fixture: typeof a) => notifications.listMyNotifications({
      tenantId: fixture.tenantId, userId: fixture.userId, roles: [], permissions: [],
    });

    const input = {
      tenantId: a.tenantId,
      lotIds: [...Object.values(lots).map(({ lotId }) => lotId), foreignLot.lotId],
      actorId: a.userId,
    };
    await notify({ ...input, skipActingSender: true });
    assert.equal((await inbox(a)).length, 0, "na retirada manual o próprio remetente não recebe");
    await notify({ ...input, actorId: randomUUID(), skipActingSender: true });
    await notify(input);
    const notices = await inbox(a);
    const lotNames = new Map(Object.entries(lots).map(([name, { lotId }]) => [lotId, name]));
    const delivered = new Set(notices.map((notice) => notice.sourceId));
    const missing = (["sent", "confirmed", "resent"] as const).filter((name) =>
      !delivered.has(lots[name].lotId),
    );
    const diagnostics = warningSources.map(({ lotId, message, phase, codes }) => ({
      lot: typeof lotId === "string" ? lotNames.get(lotId) : undefined,
      message,
      phase,
      codes,
    }));
    assert.equal(notices.length, 3, `ausentes: ${missing.join(", ")}; avisos de diagnóstico: ${JSON.stringify(diagnostics)}`);
    const expectedPlates = new Map([
      [lots.sent.lotId, "ABC1D23"],
      [lots.confirmed.lotId, "ABC2D23"],
      [lots.resent.lotId, "ABC5D23"],
    ]);
    assert.deepEqual(new Set(notices.map((notice) => notice.sourceId)), new Set(expectedPlates.keys()));
    for (const notice of notices) {
      assert.match(notice.message, new RegExp(expectedPlates.get(notice.sourceId!)!));
    }
    assert.equal((await inbox(b)).length, 0);
    assert.deepEqual(warnings, [], JSON.stringify(diagnostics));

    const inputB = { tenantId: b.tenantId, lotIds: [foreignLot.lotId] };
    await withTenantRls(admin, b.tenantId, (tx) => tx.userAccessScope.deleteMany({ where: { tenant_id: b.tenantId, user_id: b.userId } }));
    await notify(inputB);
    assert.equal((await inbox(b)).length, 0);
    assert.deepEqual(warnings, ["auction.settled_notice.recipient_ineligible"]);

    const inactiveLot = await withTenantRls(admin, a.tenantId, async (tx) => {
      const lot = await addLot(tx, a, "ABC6D23");
      await addDispatch(tx, lot, "SENT");
      await tx.user.update({ where: { tenant_id_id: { tenant_id: a.tenantId, id: a.userId } }, data: { status: "inactive" } });
      return lot;
    });
    await notify({ ...input, lotIds: [...input.lotIds, inactiveLot.lotId] });
    assert.equal((await inbox(a)).length, 3, "remetente inativo não recebe um novo aviso");
    // Os três despachos já avisados e o despacho novo agora têm o mesmo remetente inelegível.
    assert.equal(warnings.length, 5);
    assert.ok(warnings.every((message) => message === "auction.settled_notice.recipient_ineligible"));
  } finally {
    try {
      for (const tenantId of tenantIds) {
        await withTenantRls(admin, tenantId, async (tx) => {
          const where = { tenant_id: tenantId };
          await tx.notification.deleteMany({ where });
          await tx.auctionLotDispatchAttempt.deleteMany({ where });
          await tx.auctionLotDispatchItem.deleteMany({ where });
          await tx.auctionLotDispatch.deleteMany({ where });
          await tx.auctionLot.deleteMany({ where });
          await tx.auctionEvent.deleteMany({ where });
          await tx.officialAuctioneer.deleteMany({ where });
          await tx.impoundProcess.deleteMany({ where });
          await tx.userAccessScope.deleteMany({ where });
          await tx.yard.deleteMany({ where });
          await tx.branch.deleteMany({ where });
          await tx.jurisdictionProfile.deleteMany({ where });
          await tx.userCreationLog.deleteMany({ where });
          await tx.user.deleteMany({ where });
        });
        await admin.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
          await tx.cloudUsageEvent.deleteMany({ where: { tenant_id: tenantId } });
          await tx.tenant.delete({ where: { id: tenantId } });
        });
      }
    } finally {
      await admin.$disconnect();
    }
  }
});
