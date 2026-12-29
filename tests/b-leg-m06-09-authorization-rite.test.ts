import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { adaptProcessDetailResponse } from "../frontend/src/modules/patios/processes/processes.adapter.js";
import { releaseAuctionNotice, resolveReleaseStage } from "../frontend/src/modules/patios/release/release.adapter.js";
import { createMemoryAuctionService, getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { toImpoundProcessDetailDto } from "../src/modules/impound/impound.dto.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const eventName = "Leilão de veículos recolhidos";

async function fixture(enteredAt?: Date) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const events = getMemoryAuctionEventRepositoryForTests();
  const releases = getMemoryReleaseRepositoryForTests();
  const auction = createMemoryAuctionService();
  const release = createMemoryReleaseService();
  const actor = { tenantId, userId, roles: ["manager"], permissions: ["auction:reclaim", "impound:read"] } as const;
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, name: "Pátio", address: "Rua Um", timezone: "America/Sao_Paulo",
  });
  const now = new Date();
  const process = await impound.openFromRemovalAtomic({
    tenantId, profileId, serviceOrderId: randomUUID(), completedAt: now,
    originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria",
    yardId: yard.id, actorId: undefined,
  });
  const processId = process.id;

  async function transition(from: "IN_REMOVAL" | "RECEPTION" | "ACTIVE_CUSTODY", to: "RECEPTION" | "ACTIVE_CUSTODY" | "LOTTED") {
    return impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null },
        occurredAt: to === "RECEPTION" ? enteredAt ?? now : now, actorId: userId },
    });
  }

  await transition("IN_REMOVAL", "RECEPTION");
  await transition("RECEPTION", "ACTIVE_CUSTODY");
  const area = await getMemoryYardRepositoryForTests().createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await getMemoryYardRepositoryForTests().createSpot({ tenantId, areaId: area.id, code: "A1" });
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: now });
  const dailyServiceCatalogId = randomUUID();
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
  });
  const { event } = await events.create(tenantId, userId, randomUUID(), {
    name: eventName, branchId: null, auctionOn: new Date("2020-01-03T00:00:00Z"), edictOn: null,
    classification: null, legacyClassificationLabel: null,
  });
  const recipient = await getMemoryPartyRepositoryForTests().create({
    tenantId, kind: "PERSON", displayName: "Terceiro de teste", documentType: "NONE",
    isActive: true, identityConfidence: "CONFIRMED", contacts: [], documents: [], kinds: [],
  });
  const body = { ...recipientForStart, recipient_party_id: recipient.id, recipient_authorization: "AUT-TESTE" };
  const readRecipientRoles = () => getMemoryProcessPartyRoleRepositoryForTests().findActiveByParty(tenantId, processId, recipient.id);
  const readProcess = () => impound.findProcessById(tenantId, processId);
  const snapshot = async () => structuredClone({
    process: await readProcess(),
    custodyEvents: await impound.listEvents(tenantId, processId),
    recipientRoles: await readRecipientRoles(),
    release: await releases.getActiveReleaseView(tenantId, processId),
  });

  return {
    event, snapshot, readProcess,
    readDailyCharges: async () => (await charges.listCharges({ tenantId, processId }))
      .filter((charge) => charge.kind === "DAILY"),
    addDailyTariff: async () => {
      const table = await getMemoryPriceTableRepositoryForTests().create({
        tenantId, name: "Tabela de teste", currency: "BRL", version: 1, status: "published",
      });
      await getMemoryTariffRepositoryForTests().create({
        tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária",
        unitPrice: 40, currency: "BRL", origin: "test", status: "active", billingMode: "DAILY",
        validFrom: enteredAt ?? now,
      });
    },
    readDetail: async () => toImpoundProcessDetailDto(await createMemoryImpoundService().getDetail(actor, processId)),
    readDetailBinding: async () => toImpoundProcessDetailDto(
      await createMemoryImpoundService().getDetail(actor, processId),
    ).activeAuctionEvent,
    readBinding: async () => (await impound.listProcesses({ tenantId, limit: 10, offset: 0, includeListColumns: true }))
      .items.find((item) => item.id === processId)?.activeAuctionEvent,
    addLot: async () => (await events.addLot(tenantId, event.id, processId, userId, "CONSERVED", null)).lot,
    readLot: (lotId: string) => events.getLotById(tenantId, event.id, lotId),
    withdraw: (lotId: string) => auction.withdrawLot(actor, event.id, lotId, { reason: "Autorização de restituição" }),
    reclaim: async () => {
      await transition("ACTIVE_CUSTODY", "LOTTED");
      const custodySeq = (await readProcess())!.custodySeqHead;
      await auction.reclaim(actor, processId, { reason: "Retirada reclamada", custody_seq: custodySeq });
    },
    start: () => release.start(actor, processId, body),
    startRepair: () => release.startForRepair(actor, processId, {
      ...body, repair_deadline: new Date(Date.now() + 86_400_000).toISOString(),
    }),
    approveRepair: async () => release.approve(actor, processId, {
      authority_reference: "OFICIO-REPARO",
      ...(await attachReleaseDocument(actor, processId)),
    }),
  };
}

const activeLotConflict = { statusCode: 409, reason: "release_active_auction_lot", message: new RegExp(eventName) };

test("T-RITO abertura comum: vínculo detectado no repositório não lança diárias", async (t) => {
  const ctx = await fixture(new Date(Date.now() - 2.5 * 86_400_000));
  await ctx.addDailyTariff();
  const before = await ctx.snapshot();
  assert.equal(await ctx.readDetailBinding(), null);
  assert.deepEqual(await ctx.readDailyCharges(), []);

  const repo = getMemoryReleaseRepositoryForTests();
  const startReleaseAtomic = repo.startReleaseAtomic.bind(repo);
  const handoff = t.mock.method(repo, "startReleaseAtomic", async (...args: Parameters<typeof startReleaseAtomic>) => {
    await ctx.addLot();
    return startReleaseAtomic(...args);
  });
  await assert.rejects(ctx.start(), activeLotConflict);
  handoff.mock.restore();

  const binding = await ctx.readDetailBinding();
  assert.ok(binding);
  assert.deepEqual(await ctx.readDailyCharges(), []);
  assert.deepEqual(await ctx.snapshot(), before);

  await ctx.withdraw(binding.lotId);
  await ctx.start();
  assert.deepEqual((await ctx.readDailyCharges()).map((charge) => charge.periodSeq), [1, 2]);
});

for (const operation of ["start", "startRepair"] as const) {
  for (const afterReclaim of [false, true]) {
    test(`T-RITO ${operation}${afterReclaim ? " após reclaim" : ""}: exige retirada do lote antes de abrir`, async () => {
      const ctx = await fixture();
      const lot = await ctx.addLot();
      if (afterReclaim) await ctx.reclaim();
      assert.equal((await ctx.readProcess())?.status, "ACTIVE_CUSTODY");
      assert.deepEqual(await ctx.readBinding(), { id: ctx.event.id, name: eventName });
      assert.deepEqual(await ctx.readDetailBinding(), { id: ctx.event.id, name: eventName, lotId: lot.id });
      const before = await ctx.snapshot();
      const lotBefore = structuredClone(await ctx.readLot(lot.id));

      await assert.rejects(ctx[operation](), activeLotConflict);
      const linked = adaptProcessDetailResponse({ data: await ctx.readDetail() });
      assert.ok(linked);
      const notice = releaseAuctionNotice(resolveReleaseStage(linked.status, null), linked.activeAuctionEvent);
      assert.equal(notice?.title, `Veículo no leilão: ${eventName}`);
      assert.equal(notice.link.lotId, lot.id);
      assert.deepEqual(await ctx.snapshot(), before);
      assert.deepEqual(await ctx.readLot(lot.id), lotBefore);

      await ctx.withdraw(lot.id);
      assert.ok((await ctx.readLot(lot.id))?.withdrawnAt);
      assert.equal(await ctx.readBinding(), null);
      assert.equal(await ctx.readDetailBinding(), null);
      const unlinked = adaptProcessDetailResponse({ data: await ctx.readDetail() });
      assert.ok(unlinked);
      assert.equal(releaseAuctionNotice(resolveReleaseStage(unlinked.status, null), unlinked.activeAuctionEvent), null);
      await ctx[operation]();
      const after = await ctx.snapshot();
      assert.equal(after.release?.release.kind, operation === "start" ? "STANDARD" : "FOR_REPAIR");
      assert.deepEqual(after.recipientRoles.map((role) => [role.role, role.snapshot.authorization]), [["RECIPIENT", "AUT-TESTE"]]);
      assert.equal(after.process?.status, operation === "start" ? "RELEASE_IN_PROGRESS" : "ACTIVE_CUSTODY");
    });
  }
}

test("T-RITO saída para reparo: lote vinculado após a montagem impede a saída", async () => {
  const ctx = await fixture();
  await ctx.startRepair();
  await ctx.approveRepair();
  const lot = await ctx.addLot();
  const before = await ctx.snapshot();

  await assert.rejects(ctx.startRepair(), activeLotConflict);
  assert.deepEqual(await ctx.snapshot(), before);
  assert.deepEqual(await ctx.readDetailBinding(), { id: ctx.event.id, name: eventName, lotId: lot.id });

  await ctx.withdraw(lot.id);
  assert.equal(await ctx.readBinding(), null);
  assert.equal((await ctx.startRepair()).transitioned, true);
  assert.equal((await ctx.readProcess())?.status, "RELEASED_FOR_REPAIR");
});
