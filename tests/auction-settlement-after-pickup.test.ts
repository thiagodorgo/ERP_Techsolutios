import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests } from "../src/modules/parties/party.service.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { AuctionSettlementService, getMemoryAuctionSettlementRepositoryForTests } from "../src/modules/auction/auction.settlement.service.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import type { DistributeSettlementResult } from "../src/modules/auction/auction.settlement.types.js";

const impound = getMemoryImpoundRepositoryForTests();
const auction = getMemoryAuctionRepositoryForTests();
const repository = getMemoryAuctionSettlementRepositoryForTests();
const scopes = getMemoryUserAccessScopeStoreForTests();
const wrongState = { statusCode: 409, reason: "settlement_wrong_state" };

async function setup() {
  const actor: AuctionActorContext = {
    tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:pickup"],
  };
  const { tenantId, userId } = actor;
  const processId = randomUUID();
  const now = new Date();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  impound.seedProcessForTests({
    id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "AUCTION_CLOSED",
    originAuthority: "Autoridade", enteredAt: now, frozenAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now,
  });
  function sell(roundNumber: number) {
    auction.seedAttemptForTests({
      id: randomUUID(), tenantId, processId, roundNumber, outcome: "SOLD", winnerRef: "Lote 1",
      soldAmount: "9500.19", recordedBy: randomUUID(), createdAt: now, updatedAt: now,
    });
  }
  sell(1);
  const pickupService = createMemoryAuctionService();
  async function pickup() {
    const winner = await getMemoryPartyRepositoryForTests().create({
      tenantId, kind: "PERSON", displayName: "Pessoa Teste", documentType: "CPF", documentKey: "00000000001",
      identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [],
    });
    await seedMemoryConfirmedWinner(tenantId, processId, winner.id);
    await pickupService.authorizePickup(actor, processId, { winner_party_id: winner.id, collector_party_id: winner.id, transport: { modality: "DRIVEN" } });
    await pickupService.recordPickup(actor, processId);
  }
  let closings = 0;
  const service = new AuctionSettlementService(
    repository, impound, auction,
    async () => ({ claimCents: 15003, currency: "BRL" }),
    async () => {
      closings++;
      return { examined: 0, accrued: 0, errors: 0 };
    },
    async () => ({
      dailyServiceConfigured: true, debtsSettled: false, reconciliationConsistent: true, settledTotal: "0.00",
      overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 1,
    }),
    scopes,
  );
  const distribute = () => service.distribute(actor, processId, { auction_cost: "50.01", vehicle_taxes: "12.07" });
  return { actor, processId, pickup, sell, distribute, service, closings: () => closings };
}

function amounts({ settlement, allocations }: DistributeSettlementResult) {
  return {
    hammer: settlement.hammerAmount, balance: settlement.ownerBalanceAmount, shortfall: settlement.shortfallAmount,
    tiers: allocations.map(({ kind, amount }) => ({ kind, amount })),
  };
}

test("T1 · retirada antes da liquidação preserva centavos, saída e evento único no reenvio", async () => {
  const normal = await setup();
  const expected = await normal.distribute();
  await normal.pickup();
  const ctx = await setup();
  await ctx.pickup();
  const result = await ctx.distribute();
  assert.equal(result.created, true);
  assert.deepEqual(amounts(result), amounts(expected));
  assert.equal(result.settlement.ownerBalanceAmount, "9288.08");
  const replay = await ctx.distribute();
  assert.equal(replay.created, false);
  assert.deepEqual(replay, { ...result, created: false });
  const { tenantId } = ctx.actor;
  assert.equal((await impound.findProcessById(tenantId, ctx.processId))?.status, "TRANSFERRED_OUT");
  const events = await impound.listEvents(tenantId, ctx.processId);
  assert.deepEqual(events.filter(event => event.type === "AUCTION_SETTLEMENT").map(event => event.payload),
    (await impound.listEvents(normal.actor.tenantId, normal.processId)).filter(event => event.type === "AUCTION_SETTLEMENT").map(event => event.payload));
  assert.equal(events.filter(event => event.type === "AUCTION_SETTLEMENT").length, 1);
  assert.equal((await normal.distribute()).created, false);
});

test("T2 · outra saída e retirada de outra rodada recusam antes de fechar diárias", async () => {
  const other = await setup();
  const process = await impound.findProcessById(other.actor.tenantId, other.processId);
  assert.ok(process);
  impound.seedProcessForTests({ ...process, status: "TRANSFERRED_OUT" });
  const stale = await setup();
  await stale.pickup();
  stale.sell(2);
  for (const ctx of [other, stale]) {
    await assert.rejects(ctx.distribute, wrongState);
    assert.equal(ctx.closings(), 0);
    assert.equal(await repository.getByProcess(ctx.actor.tenantId, ctx.processId), undefined);
  }
});

test("T3 · outra organização não alcança o processo retirado", async () => {
  const ctx = await setup();
  await ctx.pickup();
  await assert.rejects(() => ctx.service.distribute({ ...ctx.actor, tenantId: randomUUID() }, ctx.processId, {}),
    { statusCode: 404, reason: "process_not_found" });
  assert.equal(ctx.closings(), 0);
  assert.equal(await repository.getByProcess(ctx.actor.tenantId, ctx.processId), undefined);
});

test("T5 · o repositório relê a retirada na escrita: recusa rodada forjada e arremate diverso", async () => {
  const ctx = await setup();
  await ctx.pickup();
  const directInput = (soldRound: number) => {
    const now = new Date();
    return {
      tenantId: ctx.actor.tenantId, processId: ctx.processId, expectedFrom: "AUCTION_CLOSED" as const, soldRound,
      hammerCents: 950019, allocations: [], ownerBalanceCents: 950019, shortfallCents: 0,
      chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: now },
      auctionCostCents: 0, removalStorageCents: 0, currency: "BRL",
      ownerNotifyDueAt: now, ownerClaimExpiresAt: now, occurredAt: now,
    };
  };
  // (a) RODADA FORJADA no input direto (a venda efetiva segue a 1): a relida da base na escrita recusa — mata a
  // mutação que remove `soldRound === expectedSoldRound` do predicado (sem ela, a prova passaria e gravaria).
  await assert.rejects(repository.distributeSettlementAtomic(directInput(2)), wrongState);
  // (b) RODADA DIVERSA: a rodada 2 vira a venda efetiva, mas a retirada autorizou a 1 — a relida recusa; mata a
  // mutação que remove `authorization.soldRound === soldRound` (sem ela, o caso (b) gravaria).
  ctx.sell(2);
  await assert.rejects(repository.distributeSettlementAtomic(directInput(2)), wrongState);
  assert.equal(await repository.getByProcess(ctx.actor.tenantId, ctx.processId), undefined);
});

test("T4 · a memória relê a retirada na gravação, mesmo com pré-checagem positiva", async () => {
  const ctx = await setup();
  await ctx.pickup();
  const service = new AuctionSettlementService(
    repository, impound, auction, async () => undefined,
    async () => {
      ctx.sell(2);
      return { examined: 0, accrued: 0, errors: 0 };
    },
    async () => ({
      dailyServiceConfigured: true, debtsSettled: false, reconciliationConsistent: true, settledTotal: "0.00",
      overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 1,
    }),
    scopes,
  );
  await assert.rejects(() => service.distribute(ctx.actor, ctx.processId, {}), wrongState);
  assert.equal(await repository.getByProcess(ctx.actor.tenantId, ctx.processId), undefined);
});

// G3 (j1liqaposretirada-2712-voto-c1) — CORRIDA sobreposta: dois distributeSettlementAtomic concorrentes sobre o
// processo já saído pela retirada. O await da relida da prova (provesWinnerPickupExit) fica ENTRE a leitura de
// idempotência e a inserção: sem a relida da chave DEPOIS da espera, os dois pedidos leem "sem liquidação" e os
// DOIS distribuem (2 liquidações, 2 eventos AUCTION_SETTLEMENT — o dinheiro dobra). Com o conserto, só o primeiro
// liquida; o sobreposto devolve a MESMA liquidação com created:false (espelho da serialização do FOR UPDATE Prisma).
test("T6 · pedidos sobrepostos: só um liquida o processo já saído pela retirada (corrida G3)", async () => {
  const ctx = await setup();
  await ctx.pickup();
  const now = new Date();
  const input = {
    tenantId: ctx.actor.tenantId, processId: ctx.processId, expectedFrom: "AUCTION_CLOSED" as const, soldRound: 1,
    hammerCents: 950019, allocations: [], ownerBalanceCents: 950019, shortfallCents: 0,
    chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: now },
    auctionCostCents: 0, removalStorageCents: 0, currency: "BRL",
    ownerNotifyDueAt: now, ownerClaimExpiresAt: now, occurredAt: now,
  };
  const [first, second] = await Promise.all([
    repository.distributeSettlementAtomic(input),
    repository.distributeSettlementAtomic(input),
  ]);
  assert.deepEqual([first.created, second.created], [true, false], "só um dos pedidos sobrepostos liquida");
  assert.equal(second.settlement.id, first.settlement.id, "o pedido sobreposto devolve a MESMA liquidação");
  const events = await impound.listEvents(ctx.actor.tenantId, ctx.processId);
  assert.equal(events.filter((event) => event.type === "AUCTION_SETTLEMENT").length, 1, "UM único evento de distribuição");
});
