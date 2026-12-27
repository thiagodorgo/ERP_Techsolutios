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

async function seed(admin: PrismaClient, tenantId: string, plate: string) {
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
    const [process] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_plate, status, entered_at)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, ${branch.id}::uuid, 'Autoridade', ${plate}, 'ACTIVE_CUSTODY', now())
      RETURNING id
    `;
    const author = { tenant_id: tenantId, created_by: user.id, updated_by: user.id };
    const event = await tx.auctionEvent.create({
      data: { ...author, branch_id: branch.id, name: "Leilão", auction_on: new Date(), client_action_id: randomUUID() },
    });
    const lot = await tx.auctionLot.create({
      data: {
        ...author, event_id: event.id, process_id: process.id, lot_number: "12",
        withdrawn_at: new Date(), withdraw_reason: "owner_settled_before_auction", withdrawn_by: user.id,
      },
    });
    return { tenantId, userId: user.id, lotId: lot.id, eventId: event.id, branchId: branch.id };
  });
}

async function addDispatch(tx: Prisma.TransactionClient, fixture: Awaited<ReturnType<typeof seed>>, status: string) {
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
    const a = await seed(admin, tenantIds[0], "ABC1D23");
    const b = await seed(admin, tenantIds[1], "DEF4G56");
    await withTenantRls(admin, a.tenantId, async (tx) => {
      await addDispatch(tx, a, "SENT");
      await addDispatch(tx, a, "CONFIRMED");
      await addDispatch(tx, a, "FAILED");
      await addDispatch(tx, a, "READY");
      const resent = await addDispatch(tx, a, "FAILED");
      await tx.auctionLotDispatchAttempt.create({
        data: { tenant_id: a.tenantId, dispatch_id: resent, status: "SENT", completed_at: new Date() },
      });
    });
    await withTenantRls(admin, b.tenantId, (tx) => addDispatch(tx, b, "SENT"));

    const notifications = new NotificationService(new RlsPrismaNotificationRepository(admin));
    const warnings: string[] = [];
    const notify = createPrismaSettledLotNotifier(admin, async () => notifications, (_, message) => { warnings.push(message); });
    const inbox = (fixture: typeof a) => notifications.listMyNotifications({
      tenantId: fixture.tenantId, userId: fixture.userId, roles: [], permissions: [],
    });

    const input = { tenantId: a.tenantId, lotIds: [a.lotId, b.lotId], actorId: a.userId };
    await notify({ ...input, skipActingSender: true });
    assert.equal((await inbox(a)).length, 0, "na retirada manual o próprio remetente não recebe");
    await notify({ ...input, actorId: randomUUID(), skipActingSender: true });
    await notify(input);
    const notices = await inbox(a);
    assert.equal(notices.length, 3);
    assert.ok(notices.every((notice) => notice.message.includes("ABC1D23") && notice.sourceId === a.lotId));
    assert.equal((await inbox(b)).length, 0);
    assert.deepEqual(warnings, []);

    const inputB = { tenantId: b.tenantId, lotIds: [b.lotId] };
    await withTenantRls(admin, b.tenantId, (tx) => tx.userAccessScope.deleteMany({ where: { tenant_id: b.tenantId, user_id: b.userId } }));
    await notify(inputB);
    assert.equal((await inbox(b)).length, 0);
    assert.deepEqual(warnings, ["auction.settled_notice.recipient_ineligible"]);

    await withTenantRls(admin, a.tenantId, async (tx) => {
      await tx.user.update({ where: { tenant_id_id: { tenant_id: a.tenantId, id: a.userId } }, data: { status: "inactive" } });
      await addDispatch(tx, a, "SENT");
    });
    await notify(input);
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
