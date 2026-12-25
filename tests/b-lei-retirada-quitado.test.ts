// B-LEI-RETIRADA-QUITADO — T-02/T-07 (memória): quitação parcial e acerto sem dinheiro NÃO retiram do lote;
// a retirada à mão marca o lote e mantém as recusas (404/409).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  getMemoryAuctionEventRepositoryForTests,
  getMemoryAuctionRepositoryForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import {
  createChargeServiceWithResolver,
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
  type ChargeService,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

const DAY = 86_400_000;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const PAY = at("2026-12-22T10:05");

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetAuctionRuntimeForTests();
}

function fixedService(): ChargeService {
  return createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 50, currency: "BRL" }) as never);
}

// Processo aberto 90 minutos depois da entrada, com remoção (R$ 200) e diárias de R$ 50 (mesmo molde da balcão).
async function openWorld(entry: string, removal = true) {
  resetAll();
  const tenantId = randomUUID();
  const who: ChargeActorContext = {
    tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Placa adulterada", completedAt: at(entry), actorId: undefined,
  });
  const processId = process.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(entry), actorId: undefined },
    });
  }
  const charge = getMemoryChargeRepositoryForTests();
  charge.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  if (removal) {
    await charge.createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: at(entry),
    });
  }
  return { tenantId, processId, who, accountId: account.id, service: fixedService() };
}

async function freeze(w: Awaited<ReturnType<typeof openWorld>>, when: Date): Promise<void> {
  await w.service.accrueProcess(w.tenantId, w.processId, when);
  const impound = getMemoryImpoundRepositoryForTests();
  const current = (await impound.findProcessById(w.tenantId, w.processId))!;
  impound.seedProcessForTests({ ...current, status: "RELEASE_IN_PROGRESS", frozenAt: when });
}

async function addLot(tenantId: string, processId: string): Promise<void> {
  const eventRepo = getMemoryAuctionEventRepositoryForTests();
  const { event } = await eventRepo.create(tenantId, randomUUID(), randomUUID(), {
    branchId: null, name: "Leilão T", auctionOn: new Date(Date.now() + 30 * DAY),
    edictOn: null, classification: null, legacyClassificationLabel: null,
  });
  await eventRepo.addLot(tenantId, event.id, processId, randomUUID(), null, null);
}

function hasActiveLot(tenantId: string, processId: string): Promise<boolean> {
  return getMemoryAuctionEventRepositoryForTests().hasActiveLot(tenantId, processId);
}

test("T-11 memória preserva lote com arremate efetivo e libera após inadimplência", async () => {
  const world = await openWorld("2026-12-20T09:00");
  await addLot(world.tenantId, world.processId);
  const repo = getMemoryAuctionRepositoryForTests();
  const now = new Date();
  repo.seedAttemptForTests({ id: randomUUID(), tenantId: world.tenantId, processId: world.processId,
    roundNumber: 1, outcome: "SOLD", soldAmount: "100.00", createdAt: now, updatedAt: now });
  const sold = await repo.withdrawAfterFullSettlementAtomic({ tenantId: world.tenantId, processId: world.processId, occurredAt: now });
  assert.deepEqual(sold, { withdrawn: false, lotIds: [] }, "arremate vigente não deve retirar o lote");
  assert.equal(await hasActiveLot(world.tenantId, world.processId), true);

  repo.seedAttemptForTests({ id: randomUUID(), tenantId: world.tenantId, processId: world.processId,
    roundNumber: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1, createdAt: now, updatedAt: now });
  const defaulted = await repo.withdrawAfterFullSettlementAtomic({ tenantId: world.tenantId, processId: world.processId, occurredAt: now });
  assert.equal(defaulted.withdrawn, true, "arremate superado não impede a retirada");
  assert.equal(await hasActiveLot(world.tenantId, world.processId), false);
});

test("T-02 parcial e acerto sem dinheiro não retiram", async () => {
  // (1) Parcial: paga só a remoção (devido é maior) — a porta da quitação NÃO é chamada.
  const w1 = await openWorld("2026-12-20T09:00");
  await freeze(w1, at("2026-12-22T10:00"));
  await addLot(w1.tenantId, w1.processId);
  assert.equal(await hasActiveLot(w1.tenantId, w1.processId), true, "lote ativo antes");
  const removal = (await getMemoryChargeRepositoryForTests().listCharges({ tenantId: w1.tenantId, processId: w1.processId })).find((line) => line.kind === "REMOVAL")!;
  await w1.service.settle(w1.who, w1.processId, {
    client_action_id: randomUUID(), amount: "200.00", account_id: w1.accountId, payment_method: "pix",
    charge_ids: [removal.id], occurred_at: PAY.toISOString(),
  }, PAY);
  assert.equal(await hasActiveLot(w1.tenantId, w1.processId), true, "parcial não retira do lote");

  // (2) Acerto de valor zero SEM dinheiro já pago: a entrada é corrigida para deixar a diária da manhã
  // sobre-acumulada (devido zero, acerto sem dinheiro) — a dívida fecha por estorno, não tira de leilão.
  const w2 = await openWorld("2026-12-21T09:00", false);
  await freeze(w2, at("2026-12-22T10:00"));
  const impound2 = getMemoryImpoundRepositoryForTests();
  const cur2 = (await impound2.findProcessById(w2.tenantId, w2.processId))!;
  impound2.seedProcessForTests({ ...cur2, enteredAt: at("2026-12-21T15:00") });
  await w2.service.reconcileDailyAccrual(w2.tenantId, w2.processId, w2.who.userId, PAY, at("2026-12-21T09:00"));
  await addLot(w2.tenantId, w2.processId);
  assert.equal(await hasActiveLot(w2.tenantId, w2.processId), true);
  const result = await w2.service.settle(w2.who, w2.processId, {
    client_action_id: randomUUID(), amount: "0.00", occurred_at: PAY.toISOString(),
  }, PAY);
  assert.equal(result.kind, "reconciliation", "acerto de valor zero");
  assert.equal(await hasActiveLot(w2.tenantId, w2.processId), true, "acerto sem dinheiro não retira do lote");
});

test("T-13 diária devida e ainda não lançada segura o veículo no leilão; lançada e paga, ele sai", async () => {
  const w = await openWorld("2026-12-20T09:00");
  await addLot(w.tenantId, w.processId);
  const pay = (amount: string) => w.service.settle(w.who, w.processId, {
    client_action_id: randomUUID(), amount, account_id: w.accountId, payment_method: "pix", occurred_at: PAY.toISOString(),
  }, PAY);
  // O livro só tem a remoção: pagar tudo o que está lançado não quita os dias de pátio que faltam lançar.
  await pay("200.00");
  assert.equal(await hasActiveLot(w.tenantId, w.processId), true, "diária não lançada é dívida: o lote fica");
  await w.service.accrueProcess(w.tenantId, w.processId, PAY);
  const due = (await w.service.getSettleableDueCents(w.tenantId, w.processId, PAY))!.dueCents;
  assert.ok(due > 0, "a varredura lançou as diárias devidas");
  await pay((due / 100).toFixed(2));
  assert.equal(await hasActiveLot(w.tenantId, w.processId), false, "quitou tudo: sai do lote");
});

test("T-07 a retirada à mão marca o lote e mantém as recusas", async () => {
  resetAll();
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Sem id", completedAt: at("2026-12-01T09:00"), actorId: undefined });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at("2026-12-01T09:00"), actorId: undefined } });
  }
  const current = (await impound.findProcessById(tenantId, process.id))!;
  impound.seedProcessForTests({ ...current, status: "AUCTION_PREP" });
  await addLot(tenantId, process.id);

  // Recusas mantidas, sem marcar: situação divergente e processo inexistente.
  await assert.rejects(
    () => getMemoryAuctionRepositoryForTests().withdrawSettledAtomic({ tenantId, processId: process.id, expectedFrom: "AUCTION_ELIGIBLE", actorId, occurredAt: new Date() }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 409,
    "situação divergente recusa (409)",
  );
  await assert.rejects(
    () => getMemoryAuctionRepositoryForTests().withdrawSettledAtomic({ tenantId, processId: randomUUID(), expectedFrom: "AUCTION_PREP", actorId, occurredAt: new Date() }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    "processo inexistente recusa (404)",
  );
  assert.equal(await hasActiveLot(tenantId, process.id), true, "recusas não marcam o lote");

  // Retirada à mão de verdade: marca o lote e volta à custódia.
  await getMemoryAuctionRepositoryForTests().withdrawSettledAtomic({ tenantId, processId: process.id, expectedFrom: "AUCTION_PREP", actorId, occurredAt: new Date() });
  assert.equal(await hasActiveLot(tenantId, process.id), false, "retirada à mão marca o lote");
  const after = (await impound.findProcessById(tenantId, process.id))!;
  assert.equal(after.status, "ACTIVE_CUSTODY", "volta à custódia");
});