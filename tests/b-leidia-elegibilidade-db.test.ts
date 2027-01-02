import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";


import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";
if (!process.env.DATABASE_URL) throw new Error("T-E14 requer DATABASE_URL");

const [{ prisma }, { env }, { createPrismaAuctionEligibilityPorts }, { RlsPrismaAuctionEventRepository }, { AuctionEventService }, { RlsUserAccessScopeRepository }] =
  await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/config/env.js"),
    import("../src/modules/auction/auction-eligibility-prisma.ports.js"),
    import("../src/modules/auction/auction-prisma.repository.js"),
    import("../src/modules/auction/auction.service.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
  ]);
const DAY = 86_400_000;

test("memoria e banco com a mesma regua", async (t) => {
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now });
  const slug = `regua-sem-ar-${randomUUID()}`;
  const tenant = await prisma.tenant.create({ data: { name: slug, slug } });
  const tenantId = tenant.id;
  t.after(async () => {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.auctionAttempt.deleteMany({ where: { tenant_id: tenantId } });
        await tx.processNotificationDispatch.deleteMany({ where: { tenant_id: tenantId } });
        await tx.processNotification.deleteMany({ where: { tenant_id: tenantId } });
        await tx.processLegalRestriction.deleteMany({ where: { tenant_id: tenantId } });
        await tx.attachment.deleteMany({ where: { tenant_id: tenantId } });
        await tx.intakeInspection.deleteMany({ where: { tenant_id: tenantId } });
        await tx.processCharge.deleteMany({ where: { tenant_id: tenantId } });
        await tx.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId } });
        await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tenant.delete({ where: { id: tenantId } });
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  const user = await prisma.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${slug}@test.invalid` } });
  await prisma.userAccessScope.create({
    data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
  });
  const actor = { tenantId, userId: user.id, roles: [], permissions: [] };
  const yard = await prisma.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(prisma, tenantId), name: "Pátio", address: "Rua A" } });
  const profile = await prisma.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", auction_eligible_day: 60, owner_notif_days: 10, notice_edict_day: 30, required_photo_sets: ["FRONT"] },
  });
  const auctionOn = new Date(new Date(now.getTime() + 2 * DAY).toISOString().slice(0, 10));
  const { auctionReferenceInstant } = await import("../src/modules/auction/auction.eligibility.js");
  const reference = auctionReferenceInstant(auctionOn.toISOString().slice(0, 10), now, "America/Sao_Paulo");
  const repo = new RlsPrismaAuctionEventRepository(prisma);
  const event = await prisma.auctionEvent.create({ data: {
    tenant_id: tenantId, name: "Régua de aptos", auction_on: auctionOn, classification: "SCRAP",
    client_action_id: randomUUID(), created_by: user.id, updated_by: user.id,
  } });
  const ports = await createPrismaAuctionEligibilityPorts();
  const service = new AuctionEventService(repo, new RlsUserAccessScopeRepository(prisma), ports.candidates, async () => null);

  async function seed(days: number, notice?: Pick<ProcessNotification, "channel" | "status" | "reason">, arDays?: number) {
    const enteredAt = new Date(reference.getTime() - days * DAY);
    const process = await prisma.impoundProcess.create({
      data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yard.id, status: "ACTIVE_CUSTODY",
        origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Sem identificação",
        entered_at: enteredAt,
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      },
    });
    const processId = process.id;
    const scope = { tenant_id: tenantId, process_id: processId };
    const inspection = await prisma.intakeInspection.create({ data: {
      ...scope, inspected_at: enteredAt, completed_at: enteredAt, completed_by: user.id,
      bodywork_state: "Sem avarias", paint_state: "Original", tires_state: "Bom",
      internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
    } });
    await prisma.attachment.create({ data: {
      tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspection.id,
      file_url: "https://arquivos.invalid/frente.jpg", metadata: { set: "FRONT" },
    } });
    await prisma.processCharge.create({ data: { ...scope, kind: "REMOVAL", unit_amount: "150.00", total_amount: "150.00" } });
    await prisma.processNotification.create({ data: {
      tenant_id: tenantId, process_id: processId, kind: "COMPLEMENTARY_EDICT",
      status: "ISSUED", channel: "EDICT", due_at: enteredAt, issued_at: enteredAt,
    } });
    if (notice) {
      const owner = await prisma.processNotification.create({ data: {
        tenant_id: tenantId, process_id: processId, kind: "OWNER_INITIAL",
        status: notice.status, channel: notice.channel, reason: notice.reason,
        due_at: enteredAt, issued_at: notice.status === "ISSUED" ? enteredAt : undefined,
      } });
      if (arDays !== undefined) {
        const returnedAt = new Date(reference.getTime() - arDays * DAY);
        await prisma.processNotificationDispatch.create({ data: {
          tenant_id: tenantId, process_id: processId, notification_id: owner.id, sequence: 1,
          channel: "POSTAL", ar_number: `AR-${randomUUID()}`, sent_at: enteredAt, returned_at: returnedAt,
          result: "REFUSED", returned_by: user.id, recipient_label: "Destinatário sintético",
        } });
      }
    }
    return processId;
  }

  async function list(processId: string) {
    const { items } = await service.listEligible(actor, event.id, { process_id: processId, offset: 0, limit: 1 });
    assert.equal(items.length, 1);
    return items[0];
  }

  const registered = [
    { status: "ISSUED", channel: "EDICT" },
    { status: "ISSUED", channel: "IN_PERSON" },
    { status: "WAIVED", reason: "Dispensa fundamentada" },
  ] as const;
  const candidates: { id: string; days: number }[] = [];
  for (const notice of registered) {
    for (const days of [59, 60]) candidates.push({ id: await seed(days, notice), days });
  }
  const withoutNotice: string[] = [];
  for (const days of [59, 60]) {
    withoutNotice.push(
      await seed(days),
      await seed(days, { status: "ISSUED", channel: "PHONE_MESSAGE" }),
      await seed(days, { status: "ISSUED", channel: "POSTAL" }),
    );
  }
  const ar59 = await seed(59, { status: "ISSUED", channel: "POSTAL" }, 29);
  const ar60 = await seed(60, { status: "ISSUED", channel: "POSTAL" }, 30);
  for (const enabled of [true]) {
    for (const row of candidates) {
      assert.deepEqual((await list(row.id)).reasons, row.days === 60 ? [] : ["deadline_not_reached"]);
    }
    for (const id of withoutNotice) {
      const result = await list(id);
      assert.equal(result.eligible, false);
      assert.ok(result.reasons.includes("owner_notice_missing"));
    }
    assert.deepEqual((await list(ar59)).reasons, ["deadline_not_reached"]);
    assert.equal((await list(ar60)).eligible, true);
  }

  const { auctionReadiness } = await import("../src/modules/auction/auction.eligibility.js");
  for (const row of candidates) {
    const memory = auctionReadiness({ enteredAt: new Date(reference.getTime() - row.days * DAY), registeredNotice: true,
      auctionEligibleDay: 60, restrictionAlerts: [] }, { now, auctionOn: auctionOn.toISOString().slice(0, 10), timezone: "America/Sao_Paulo" });
    const stored = await list(row.id);
    assert.deepEqual(stored.reasons, memory.reasons);
    assert.equal(stored.eligible_from, memory.eligible_from);
  }
  for (const [id, days] of [[ar59, 59], [ar60, 60]] as const) {
    const stored = await list(id);
    const memory = auctionReadiness({ enteredAt: new Date(reference.getTime() - days * DAY), ownerArAt: new Date(reference.getTime() - (days - 30) * DAY),
      auctionEligibleDay: 60, restrictionAlerts: [] }, { now, auctionOn: auctionOn.toISOString().slice(0, 10), timezone: "America/Sao_Paulo" });
    assert.deepEqual(stored.reasons, memory.reasons);
    assert.equal(stored.eligible_from, memory.eligible_from);
  }
  await t.test("idem no banco", async () => {
    const id = await seed(120, registered[0]);
    const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const { requireAuctionOn } = await import("../src/modules/auction/auction-daily-stop.js");
    const { localDateStr } = await import("../src/utils/local-calendar.js");
    const previousSaleOn = localDateStr(new Date(now.getTime() - 3 * DAY), "America/Sao_Paulo");
    const otherSaleOn = localDateStr(new Date(now.getTime() - 5 * DAY), "America/Sao_Paulo");
    await prisma.auctionAttempt.createMany({ data: [
      { tenant_id: tenantId, process_id: id, round_number: 1, outcome: "SOLD", sold_amount: "100.00", auctioned_on: new Date(otherSaleOn) },
      { tenant_id: tenantId, process_id: id, round_number: 2, outcome: "NO_PAYMENT", defaulted_sale_round: 1 },
      { tenant_id: tenantId, process_id: id, round_number: 3, outcome: "SOLD", sold_amount: "120.00", auctioned_on: new Date(previousSaleOn) },
      { tenant_id: tenantId, process_id: id, round_number: 4, outcome: "NO_PAYMENT", defaulted_sale_round: 3 },
      { tenant_id: tenantId, process_id: id, round_number: 5, outcome: "SOLD", sold_amount: "130.00", auctioned_on: new Date(localDateStr(now, "America/Sao_Paulo")) },
    ] });
    const calendar = await new PrismaAuctionRepository(prisma).getSaleCalendar(tenantId, id);
    assert.equal(calendar.previousSaleOn, previousSaleOn);
    assert.throws(() => requireAuctionOn(calendar, otherSaleOn, true, now), { statusCode: 422, reason: "auction_date_invalid" });
    assert.equal(requireAuctionOn(calendar, previousSaleOn, true, now), previousSaleOn);
    const today = localDateStr(now, "America/Sao_Paulo");
    assert.equal(requireAuctionOn(calendar, today, true, now), today);
    await prisma.auctionAttempt.deleteMany({ where: { tenant_id: tenantId, process_id: id } });
  });
});
