import assert from "node:assert/strict";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
import test from "node:test";
import { randomUUID } from "node:crypto";

import { auctionDailyStop } from "../src/modules/auction/auction-daily-stop.js";
import { endOfLocalDay, localDateStr } from "../src/modules/charging/charge.accrual.js";
import { computeReleaseChargeState, createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { AccrualContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { auctionSaleFixture } from "./helpers/auction-sale-calendar-fixture.js";

test("T-E02 diaria: a hora do lancamento nao muda o numero", () => {
  for (const timezone of ["America/Sao_Paulo", "America/New_York", "Asia/Tokyo"]) {
    const enteredAt = new Date(endOfLocalDay("2026-01-01", timezone).getTime() - 6 * 3_600_000);
    const frozenAt = endOfLocalDay("2026-05-11", timezone);
    for (const model of ["ROLLING_24H", "DATE_BASED"] as const) {
      const ctx = {
        enteredAt, frozenAt, timezone, model, cap: "UNLIMITED", suspensions: [],
        dailyDateMidnightRule: true,
      } as AccrualContext;
      const count = model === "ROLLING_24H" ? 130 : 131;
      const measured = [-20, -8, 0, 8, 8 * 24].map((hours) =>
        computeReleaseChargeState(ctx, [], new Date(frozenAt.getTime() + hours * 3_600_000)).nAccrueAtFreeze,
      );
      assert.deepEqual(measured, Array(5).fill(count), `${timezone} ${model}`);
    }
  }
});

test("T-E02 corte usa o último instante mesmo com a última hora repetida", () => {
  assert.equal(
    auctionDailyStop({ auctionOn: "2018-02-17", timezone: "America/Sao_Paulo" }).toISOString(),
    "2018-02-18T02:59:59.999Z",
  );
});

const DAY = 86_400_000;
const timezone = "America/Sao_Paulo";
const entry = new Date("2026-01-01T15:00:00.000Z");
const atDay = (day: number) => new Date(entry.getTime() + day * DAY);
const saleDate = (day: number) => localDateStr(atDay(day), timezone);
const sale = { round_number: 1, winner_ref: "Arrematante", sold_amount: "8000.00", sale_note_reference: "NF-1" };

async function scenario(enteredAt = entry, setupDay = 100) {
  const atDay = (day: number) => new Date(enteredAt.getTime() + day * DAY);
  const { AuctionService, getMemoryAuctionRepositoryForTests, getMemoryAuctionEventRepositoryForTests, createMemoryAuctionService } =
    await import("../src/modules/auction/auction.service.js");
  const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const { getMemoryPriceTableRepositoryForTests } = await import("../src/modules/price-tables/price-table.service.js");
  const { getMemoryTariffRepositoryForTests } = await import("../src/modules/tariffs/tariff.service.js");
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const profileId = randomUUID();
  const serviceCatalogId = randomUUID();
  const actor = { tenantId, userId, roles: ["manager"], permissions: ["auction:record_result", "auction:manage"] };
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const impound = getMemoryImpoundRepositoryForTests();
  const repository = getMemoryAuctionRepositoryForTests();
  createMemoryAuctionService();
  const charges = createMemoryChargeService();
  const chargeRepository = getMemoryChargeRepositoryForTests();
  chargeRepository.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: serviceCatalogId,
  });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40, currency: "BRL", origin: "test", status: "active",
  });
  const process = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Sem placa", completedAt: enteredAt,
  });
  const ids = { tenantId, processId: process.id };
  repository.setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId, name: "Pátio", address: "Rua Sintética, 1", timezone });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Área" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "01" });
  await impound.assignSpotAtomic({ ...ids, spotId: spot.id, occurredAt: enteredAt });
  await impound.applyTransition({
    ...ids, expectedFrom: "IN_REMOVAL", to: "AUCTION_ELIGIBLE", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { to: "AUCTION_ELIGIBLE" }, occurredAt: enteredAt },
  });
  await seedAuctionOwnerAr(tenantId, process.id, enteredAt);
  await repository.registerEdictAtomic({
    ...ids, roundNumber: 1, classification: "CONSERVED", edictReference: "EDITAL-1",
    publishedAt: atDay(Math.max(0, setupDay - 20)), businessDays: 15, occurredAt: atDay(Math.max(0, setupDay - 20)),
  } as Parameters<typeof repository.registerEdictAtomic>[0]);
  await repository.setAppraisalAtomic({
    ...ids, roundNumber: 1, appraisalAmount: "5000.00", minBidAmount: "4000.00",
  } as Parameters<typeof repository.setAppraisalAtomic>[0]);
  await impound.applyTransition({
    ...ids, expectedFrom: "AUCTION_ELIGIBLE", to: "AUCTION_PREP", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { to: "AUCTION_PREP" }, occurredAt: atDay(setupDay) },
  });
  await repository.lotAuctionAtomic({ ...ids, expectedFrom: "AUCTION_PREP", roundNumber: 1, occurredAt: atDay(setupDay) });
  const service = new AuctionService(repository, impound, async () => undefined, async () => [], async () => undefined,
    async () => false,
    (tenant, id, cutoff, actorId, excluded) => charges.accrueProcess(tenant, id, cutoff, actorId, undefined, excluded),
    charges.getReleaseChargeState.bind(charges), async () => true, async () => true,
    undefined, scopes);
  const book = () => chargeRepository.listCharges(ids);
  const state = () => repository.getState(tenantId, process.id);
  const accrue = (day: number) => charges.accrueProcess(tenantId, process.id, atDay(day), userId);
  const record = (fields: Record<string, unknown> = {}) => service.recordSale(actor, process.id, { ...sale, ...fields });
  async function linkEvent(day: number) {
    const events = getMemoryAuctionEventRepositoryForTests();
    repository.setEventRepository(events);
    const { event } = await events.create(tenantId, userId, randomUUID(), {
      name: "Leilão", auctionOn: new Date(saleDate(day)), edictOn: null, branchId: null, classification: null, legacyClassificationLabel: null,
    });
    await events.addLot(tenantId, event.id, process.id, userId, "CONSERVED", null);
  }
  return { ids, actor, impound, chargeRepository, book, state, accrue, record, linkEvent };
}

for (const hour of ["00:30", "23:30"]) {
  test(`Venda às ${hour} no pátio congela no fim do mesmo dia com 90 diárias`, async (t) => {
    const asOf = new Date(`2026-12-28T${hour}:00-03:00`);
    const { enteredAt, auctionOn } = auctionSaleFixture(90, asOf);
    t.mock.timers.enable({ apis: ["Date"], now: asOf });
    const ctx = await scenario(enteredAt, 80);
    const result = await ctx.record({ auction_on: auctionOn });

    const process = await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId);
    assert.equal(process?.frozenAt?.toISOString(), "2026-12-29T02:59:59.999Z");
    assert.equal((await ctx.book()).filter((line) => line.kind === "DAILY").length, 90);
    assert.equal(result.attempt.debtSnapshotAmount, "3600.00");
  });
}

test("T-E01 diária em memória: 138 lançadas, 8 estornadas e saldo de 130", async () => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(138)).accrued, 138);
  await ctx.linkEvent(130);
  const result = await ctx.record();
  assert.equal(result.attempt.auctionedOn, saleDate(130));
  assert.equal(result.attempt.debtSnapshotAmount, "5200.00");
  const book = await ctx.book();
  const reversed = book.filter((line) => line.kind === "ADJUSTMENT");
  assert.equal(reversed.length, 8);
  assert.deepEqual(reversed.map((line) => line.adjustmentOfChargeId).sort(),
    book.filter((line) => line.kind === "DAILY" && line.periodSeq! > 130).map((line) => line.id).sort());
  const process = await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId);
  assert.equal(process?.frozenAt?.toISOString(), endOfLocalDay(saleDate(130), timezone).toISOString());
});

test("T-E04 data faltante ou diferente recusa e preserva o livro", async () => {
  const ctx = await scenario();
  const before = await ctx.book();
  await assert.rejects(ctx.record(), { statusCode: 422, reason: "auction_date_required" });
  await ctx.linkEvent(130);
  await assert.rejects(ctx.record({ auction_on: saleDate(129) }), { statusCode: 422, reason: "auction_date_differs" });
  await assert.rejects(ctx.record({ auction_on: saleDate(-1), accept_auction_date: true }), { statusCode: 422, reason: "auction_date_invalid" });
  assert.deepEqual(await ctx.book(), before);
  assert.equal((await ctx.state())?.attempts.length, 0);
  const accepted = await ctx.record({ auction_on: saleDate(129), accept_auction_date: true });
  assert.equal(accepted.attempt.auctionedOn, saleDate(129));
  await assert.rejects(ctx.record({ auction_on: saleDate(130), accept_auction_date: true }), { statusCode: 422, reason: "auction_date_differs" });
});

test("T-E01 diária posterior paga devolve 409 e preserva o livro", async () => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(138)).accrued, 138);
  const { charges } = ctx.chargeRepository as unknown as { charges: ProcessCharge[] };
  const paidIndex = charges.findIndex((charge) => charge.tenantId === ctx.ids.tenantId
    && charge.processId === ctx.ids.processId && charge.kind === "DAILY" && charge.periodSeq === 138);
  assert.notEqual(paidIndex, -1);
  charges[paidIndex] = { ...charges[paidIndex]!, settledAt: atDay(138) };
  const before = await ctx.book();
  await assert.rejects(ctx.record({ auction_on: saleDate(130) }), { statusCode: 409, reason: "auction_daily_reversal_blocked" });
  assert.deepEqual(await ctx.book(), before);
  assert.deepEqual((await ctx.state())?.attempts, []);
});

test("T-E01 falha após o lançamento das diárias restaura o livro e a custódia", async (t) => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(129)).accrued, 129);
  const before = await ctx.book();
  const stateBefore = await ctx.state();
  t.mock.method(ctx.impound, "applyTransition", async () => {
    assert.equal((await ctx.book()).filter((line) => line.kind === "DAILY").length, 130);
    throw new Error("falha de gravação simulada");
  });
  await assert.rejects(ctx.record({ auction_on: saleDate(130) }), /falha de gravação simulada/);
  assert.deepEqual(await ctx.book(), before);
  assert.deepEqual(await ctx.state(), stateBefore);
});

test("T-E01 venda no repositório Prisma chama o estorno antes de fotografar a dívida", async (t) => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(138)).accrued, 138);
  const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const { PrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  const occurredAt = atDay(138);
  const tx = {
    auctionAttempt: {
      create: async ({ data }: { data: Record<string, unknown> }) => ({
        ...data, id: randomUUID(), notes: null, created_at: occurredAt, updated_at: occurredAt,
      }),
    },
    impoundProcess: { update: async () => undefined },
    impoundOutboxEvent: { create: async () => undefined },
    // Entrada sem composição registrada: o processo não é isento.
    chargeEntryReceipt: { findUnique: async () => null },
  };
  const auction = new PrismaAuctionRepository(tx as never);
  Object.assign(tx, { $queryRaw: async () => [{ entered_at: entry, owner_ar_at: entry, owner_notified: true, registered_notice: true, eligible_days: 60, timezone }] });
  Object.assign(auction, {
    lockProcess: async () => ({ status: "LOTTED", frozen_at: null, custody_seq_head: 1 }),
    readAttemptForRound: async () => [],
    readEdictForRound: async () => ({
      status: "LOTTED", classification: "CONSERVED", publishedAt: atDay(80), businessDays: 15,
      edictReference: "EDITAL-1", minBidAmount: "4000.00",
    }),
    lockYardTimezoneTx: async () => undefined,
    closeDailySuspensionTx: async () => false,
    getSaleCalendar: async () => ({ timezone, enteredAt: entry }),
    appendEventTx: async () => ({ id: randomUUID(), seq: 2, hash: "hash", payload: { to: "AUCTIONED" } }),
  });
  t.mock.method(PrismaChargeRepository.prototype, "loadAccrualContext",
    () => ctx.chargeRepository.loadAccrualContext(ctx.ids.tenantId, ctx.ids.processId));
  t.mock.method(PrismaChargeRepository.prototype, "listCharges", ctx.book);
  t.mock.method(PrismaChargeRepository.prototype, "maxDailyPeriodSeq", async () => 138);
  t.mock.method(PrismaChargeRepository.prototype, "reverseDailyCharges", function (
    this: PrismaChargeRepository,
    input: Parameters<PrismaChargeRepository["reverseDailyCharges"]>[0],
  ) {
    assert.equal((this as unknown as { client: unknown }).client, tx);
    return ctx.chargeRepository.reverseDailyCharges(input);
  });

  const result = await auction.recordSaleAtomic({
    ...ctx.ids, actorId: ctx.actor.userId, expectedFrom: "LOTTED", roundNumber: 1, winnerRef: sale.winner_ref,
    soldAmount: sale.sold_amount, saleNoteReference: sale.sale_note_reference, auctionOn: saleDate(130), occurredAt,
  });
  assert.equal(result.attempt.debtSnapshotAmount, "5200.00");
  assert.equal((await ctx.book()).filter((line) => line.kind === "ADJUSTMENT").length, 8);
});

test("T-E01 pausa histórica da venda tardia e inadimplência não se sobrepõem", async () => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(100)).accrued, 100);
  await ctx.impound.openDailySuspension(ctx.ids.tenantId, ctx.ids.processId, atDay(100), "AUCTION");
  const result = await ctx.record({ auction_on: saleDate(130) });
  assert.equal(result.attempt.debtSnapshotAmount, "4000.00");

  const { getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
  await getMemoryAuctionRepositoryForTests().defaultAuctionAtomic({
    ...ctx.ids, actorId: ctx.actor.userId, expectedFrom: "AUCTIONED", roundNumber: 2, occurredAt: atDay(141),
  });
  const charges = createMemoryChargeService();
  const state = await charges.getReleaseChargeState(ctx.ids.tenantId, ctx.ids.processId, atDay(141));
  assert.equal(state?.nAccrueAtFreeze, 100);
  const pauses = await ctx.impound.listDailySuspensions(ctx.ids.tenantId, ctx.ids.processId);
  assert.equal(pauses[0]?.to?.getTime(), pauses[1]?.from.getTime());
});

test("G3 São Paulo: venda com diária posterior paga em dia de 25 ou 23 horas não grava", async () => {
  const cases = [
    { entry: "2019-02-15T02:30:00Z", auctionOn: "2019-02-16", refs: ["2019-02-15", "2019-02-16", "2019-02-16"] },
    { entry: "2018-11-03T01:30:00Z", auctionOn: "2018-11-04", refs: ["2018-11-02", "2018-11-03", "2018-11-04"] },
  ];
  for (const { entry, auctionOn, refs } of cases) {
    const ctx = await scenario(new Date(entry), 0);
    assert.equal((await ctx.accrue(3)).accrued, 3);
    const { charges } = ctx.chargeRepository as unknown as { charges: ProcessCharge[] };
    const daily = charges.filter((line) => line.tenantId === ctx.ids.tenantId && line.processId === ctx.ids.processId && line.kind === "DAILY");
    assert.deepEqual(daily.map((line) => line.refDate), refs);
    const paid = daily[2]!;
    charges[charges.indexOf(paid)] = { ...paid, settledAt: new Date("2019-02-19T03:00:00Z") };
    // A cobrança recente continua tendo três linhas; a custódia e o AR já cumpriram o prazo legal.
    const { resetNotificationRuntimeForTests } = await import("../src/modules/impound/impound.notifications.service.js");
    const enteredAt = new Date(Date.parse(entry) - 90 * DAY);
    ctx.impound.seedProcessForTests({ ...(await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId))!, enteredAt });
    resetNotificationRuntimeForTests();
    await seedAuctionOwnerAr(ctx.ids.tenantId, ctx.ids.processId, enteredAt);
    const book = await ctx.book();
    const state = await ctx.state();
    const process = await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId);
    await assert.rejects(ctx.record({ auction_on: auctionOn }), { statusCode: 409, reason: "auction_daily_reversal_blocked" }, auctionOn);
    assert.deepEqual(await ctx.book(), book);
    assert.deepEqual(await ctx.state(), state);
    assert.deepEqual(await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId), process);
  }
});

test("G5 resgate no dia do arremate cancela a pausa futura e volta a lançar até 180 diárias", async () => {
  const ctx = await scenario();
  assert.equal((await ctx.accrue(170)).accrued, 170);
  const { getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
  const repository = getMemoryAuctionRepositoryForTests();
  const saleDay = saleDate(170);
  await ctx.impound.openDailySuspension(ctx.ids.tenantId, ctx.ids.processId, atDay(170), "AUCTION");
  await ctx.record({ auction_on: saleDay });
  const reclaimedAt = new Date(atDay(170).getTime() + 3_600_000);
  await repository.defaultAuctionAtomic({
    ...ctx.ids, expectedFrom: "AUCTIONED", roundNumber: 2, occurredAt: reclaimedAt,
  });
  const before = await ctx.impound.findProcessById(ctx.ids.tenantId, ctx.ids.processId);
  assert.equal(before?.status, "LOTTED");
  assert.deepEqual((await ctx.impound.listDailySuspensions(ctx.ids.tenantId, ctx.ids.processId)).at(-1), {
    from: auctionDailyStop({ auctionOn: saleDay, timezone }), to: undefined,
  });
  const reclaimed = await repository.reclaimAtomic({
    ...ctx.ids, expectedFrom: "LOTTED", expectedCustodySeq: before!.custodySeqHead, occurredAt: reclaimedAt,
  });
  assert.equal(reclaimed.status, "ACTIVE_CUSTODY");
  const periods = await ctx.impound.listDailySuspensions(ctx.ids.tenantId, ctx.ids.processId);
  assert.deepEqual(periods, [
    { from: atDay(170), to: reclaimedAt },
    { from: reclaimedAt, to: reclaimedAt },
  ]);
  assert.equal((await ctx.accrue(190)).accrued, 10);
  assert.equal((await ctx.accrue(210)).accrued, 0);
  assert.equal((await ctx.book()).filter((line) => line.kind === "DAILY").length, 180);
});
