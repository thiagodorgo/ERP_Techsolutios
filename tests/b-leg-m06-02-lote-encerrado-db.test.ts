import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaAuctionEventRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { AuctionError } from "../src/modules/auction/auction.types.js";

test("T-P05-db: recusa do lote retirado preserva as linhas e permite outro evento", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres fornece DATABASE_URL");
  const db = createPrismaClient(url);
  const repo = new RlsPrismaAuctionEventRepository(db);
  let tenantId: string | undefined;
  t.after(async () => {
    try {
      if (tenantId) {
        const tenant_id = tenantId;
        await withTenantRls(db, tenant_id, async (tx) => {
          await tx.auctionLot.deleteMany({ where: { tenant_id } });
          await tx.auctionEvent.deleteMany({ where: { tenant_id } });
          await tx.impoundProcess.deleteMany({ where: { tenant_id } });
          await tx.jurisdictionProfile.deleteMany({ where: { tenant_id } });
          await tx.user.deleteMany({ where: { tenant_id } });
          await tx.tenant.delete({ where: { id: tenant_id } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  });

  const tag = randomUUID();
  const tenant = await db.tenant.create({ data: { name: "Lote encerrado", slug: "lote-encerrado-" + tag } });
  const tenant_id = tenant.id;
  tenantId = tenant_id;
  const { user, event, nextEvent, closedProcess, newProcess } = await withTenantRls(db, tenant_id, async (tx) => {
    const user = await tx.user.create({ data: { tenant_id, name: "Operador", email: tag + "@test.invalid" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Convênio", scope: "PUBLIC_AGREEMENT" } });
    const entered_at = new Date(Date.now() - 90 * 86_400_000);
    const createProcess = () => tx.impoundProcess.create({ data: {
      tenant_id, profile_id: profile.id, origin_authority: "Autoridade",
      regime_scope: profile.scope,
      regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day,
      regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model,
      regime_daily_cap: profile.daily_cap,
      regime_release_requirements: profile.release_requirements,
      status: "AUCTION_ELIGIBLE", entered_at, vehicle_unidentified: true, unidentified_reason: "Identificação pendente",
    } });
    const auction_on = new Date(Date.now() + 30 * 86_400_000);
    const createEvent = (name: string) => tx.auctionEvent.create({ data: {
      tenant_id, name, auction_on, status: "DRAFT", client_action_id: randomUUID(), created_by: user.id, updated_by: user.id,
    } });
    return {
      user, event: await createEvent("Primeiro leilão"), nextEvent: await createEvent("Próximo leilão"),
      closedProcess: await createProcess(), newProcess: await createProcess(),
    };
  });

  const before = await repo.addLots(tenant_id, event.id, [closedProcess.id], user.id, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  assert.equal(before.created_count, 1);
  const lotId = before.items[0].lot.id;
  const repeat = await repo.addLots(tenant_id, event.id, [closedProcess.id], user.id, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  assert.equal(repeat.created_count, 0);
  assert.equal(repeat.skipped_count, 1);
  assert.equal(repeat.items[0].lot.id, lotId);

  const withdrawnAt = new Date();
  await withTenantRls(db, tenant_id, (tx) => tx.auctionLot.update({
    where: { id: lotId },
    data: { withdrawn_at: withdrawnAt, withdrawn_by: user.id, withdraw_reason: "Retirada de teste" },
  }));
  const firstEventRows = () => withTenantRls(db, tenant_id, (tx) => tx.auctionLot.findMany({
    where: { tenant_id, event_id: event.id },
    select: { id: true, process_id: true, status: true, withdrawn_at: true },
  }));

  await assert.rejects(
    () => repo.addLots(tenant_id, event.id, [newProcess.id, closedProcess.id], user.id, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" }),
    (error: unknown) => {
      assert.ok(error instanceof AuctionError);
      assert.deepEqual([error.statusCode, error.code, error.reason], [409, "AUCTION_CONFLICT", "lot_already_closed_in_event"]);
      return true;
    },
  );
  assert.deepEqual(await firstEventRows(), [{
    id: lotId, process_id: closedProcess.id, status: "PLANNED", withdrawn_at: withdrawnAt,
  }]);

  const next = await repo.addLots(tenant_id, nextEvent.id, [closedProcess.id], user.id, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  assert.equal(next.created_count, 1);
  const persisted = await withTenantRls(db, tenant_id, (tx) => tx.auctionLot.findFirstOrThrow({
    where: { tenant_id, id: next.items[0].lot.id },
    select: { event_id: true, process_id: true, status: true, withdrawn_at: true },
  }));
  assert.deepEqual(persisted, {
    event_id: nextEvent.id, process_id: closedProcess.id, status: "PLANNED", withdrawn_at: null,
  });
});
