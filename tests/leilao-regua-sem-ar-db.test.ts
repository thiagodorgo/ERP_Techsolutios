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

test("regua: sem AR so com aviso registrado", async (t) => {
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now });
  const originalFlag = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
  const slug = `regua-sem-ar-${randomUUID()}`;
  const tenant = await prisma.tenant.create({ data: { name: slug, slug } });
  const tenantId = tenant.id;
  t.after(async () => {
    env.AUCTION_TERM_FROM_ENTRY_ENABLED = originalFlag;
    try {
      await prisma.$transaction(async (tx) => {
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
  const ar59 = await seed(120, { status: "ISSUED", channel: "POSTAL" }, 59);
  const ar60 = await seed(120, { status: "ISSUED", channel: "POSTAL" }, 60);
  for (const enabled of [false, true]) {
    env.AUCTION_TERM_FROM_ENTRY_ENABLED = enabled;
    for (const row of candidates) {
      assert.deepEqual((await list(row.id)).reasons, enabled && row.days === 60 ? [] : ["deadline_not_reached"]);
    }
    for (const id of withoutNotice) {
      const result = await list(id);
      assert.equal(result.eligible, false);
      assert.ok(result.reasons.includes("owner_notice_missing"));
    }
    assert.deepEqual((await list(ar59)).reasons, ["deadline_not_reached"]);
    assert.equal((await list(ar60)).eligible, true);
  }

  for (const [type, reason] of [["BLOCK", "block_restriction"], ["JUDICIAL_CASE", "judicial_case_restriction"], ["RENAJUD", undefined]] as const) {
    const processId = await seed(60, registered[0]);
    const restriction = await prisma.processLegalRestriction.create({ data: {
      tenant_id: tenantId, process_id: processId, type, reason: "Registro de restrição",
      origin: "OFFICIAL_DOCUMENT", valid_from: new Date(now.getTime() - DAY),
    } });
    const blocked = await list(processId);
    assert.deepEqual(blocked.reasons, reason ? [reason] : []);
    assert.equal(blocked.restriction_alerts.some((alert) => alert.type === type), true);
    if (reason) {
      await prisma.processLegalRestriction.update({ where: { id: restriction.id }, data: {
        valid_to: now, closure_reason: "Ordem de liberação registrada",
      } });
      const released = await list(processId);
      assert.equal(released.eligible, true);
      assert.deepEqual(released.restriction_alerts, []);
    }
  }

  await t.test("T-L2-SELECAO · CA-E14/CA-E15 · régua sem AR, bloqueio e vistoria na mesma seleção", async () => {
    env.AUCTION_TERM_FROM_ENTRY_ENABLED = true;
    const eligibleId = await seed(60, registered[0]);
    const earlyId = await seed(59, registered[0]);
    const blockedId = await seed(60, registered[0]);
    const uninspectedId = await seed(60, registered[0]);
    await prisma.processLegalRestriction.create({ data: {
      tenant_id: tenantId, process_id: blockedId, type: "BLOCK", reason: "Bloqueio vigente",
      origin: "OFFICIAL_DOCUMENT", valid_from: new Date(now.getTime() - DAY),
    } });
    const uncompleted = await prisma.intakeInspection.updateMany({
      where: { tenant_id: tenantId, process_id: uninspectedId },
      data: { completed_at: null, completed_by: null },
    });
    assert.equal(uncompleted.count, 1);

    await assert.rejects(service.previewLots(actor, event.id, {
      process_ids: [eligibleId, earlyId, blockedId, uninspectedId],
    }), {
      items: [
        { process_id: earlyId, reasons: ["deadline_not_reached"] },
        { process_id: blockedId, reasons: ["block_restriction"] },
        { process_id: uninspectedId, reasons: ["auction_custody_inspection_incomplete"] },
      ],
    });
  });
});
