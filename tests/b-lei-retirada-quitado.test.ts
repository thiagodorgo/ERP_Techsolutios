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
type Model = "ROLLING_24H" | "CALENDAR" | "DATE_BASED";

async function openWorld(entry: string, removal = true, model: Model = "ROLLING_24H") {
  resetAll();
  const tenantId = randomUUID();
  const who: ChargeActorContext = {
    tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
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
  charge.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model, cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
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
  await eventRepo.addLot(tenantId, event.id, processId, randomUUID(), "CONSERVED", null);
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

// Preparação do leilão com o período sem diária aberto, a partir de um veículo em custódia.
async function prepareAuction(w: Awaited<ReturnType<typeof openWorld>>, suspendedFrom: Date): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  impound.seedProcessForTests({ ...(await impound.findProcessById(w.tenantId, w.processId))!, status: "AUCTION_PREP" });
  await impound.openDailySuspension(w.tenantId, w.processId, suspendedFrom, "AUCTION");
}

// O caminho do balcão: paga por pix na data informada; depois a varredura passa. Tudo com o relógio parado em PAY.
function counter(w: Awaited<ReturnType<typeof openWorld>>) {
  const impound = getMemoryImpoundRepositoryForTests();
  return {
    pay: (amount: string, paidOn: string) => w.service.settle(w.who, w.processId, {
      client_action_id: randomUUID(), amount, account_id: w.accountId, payment_method: "pix", occurred_at: paidOn,
    }, PAY),
    sweep: async (when = PAY) => (await w.service.accrueProcess(w.tenantId, w.processId, when)).accrued,
    due: async (when = PAY) => (await w.service.getSettleableDueCents(w.tenantId, w.processId, when))!.dueCents,
    inAuction: () => hasActiveLot(w.tenantId, w.processId),
    status: async () => (await impound.findProcessById(w.tenantId, w.processId))!.status,
    suspensions: () => impound.listDailySuspensions(w.tenantId, w.processId),
  };
}

for (const posted of [true, false]) {
  test(`T-14 pagamento com data para trás que deixa dia devido não tira do leilão (diárias ${posted ? "já lançadas" : "por lançar"})`, async () => {
    const w = await openWorld("2026-12-15T09:00");
    await addLot(w.tenantId, w.processId);
    const c = counter(w);
    // 7 diárias até o registro (22/12); até 18/12 são 3. O próprio ato estorna as 4 posteriores à data informada.
    assert.equal(await c.sweep(posted ? PAY : at("2026-12-18T23:00")), posted ? 7 : 3);
    await c.pay("350.00", "2026-12-18");
    assert.equal(await c.inAuction(), true, "4 dias ainda são devidos: fica no leilão");
    assert.equal(await c.sweep(), 4);
    assert.equal(await c.due(), 20_000);
    await c.pay("200.00", "2026-12-22");
    assert.equal(await c.inAuction(), false, "quitou de verdade: sai na mesma operação");
    assert.equal(await c.sweep(at("2026-12-24T10:00")), 0);
    assert.equal(await c.due(at("2026-12-24T10:00")), 0);
  });
}

// Entrada 12/12 09:00, preparação em 18/12 10:00: 6 voltas de 24 h, 7 datas no dia civil, 6 dias por diferença de datas.
for (const [model, amount] of [["ROLLING_24H", "500.00"], ["CALENDAR", "550.00"], ["DATE_BASED", "500.00"]] as const) {
  test(`T-15 em preparação, quitou com data para trás: sai do leilão sem dever nada (${model})`, async () => {
    const w = await openWorld("2026-12-12T09:00", true, model);
    const start = at("2026-12-18T10:00");
    const c = counter(w);
    await c.sweep(start);
    await addLot(w.tenantId, w.processId);
    await prepareAuction(w, start);
    const ledger = getMemoryChargeRepositoryForTests();
    const ids = async () => (await ledger.listCharges({ tenantId: w.tenantId, processId: w.processId }))
      .filter((line) => line.kind === "DAILY").map((line) => line.id);
    const postedBefore = await ids();
    await c.pay(amount, "2026-12-20");
    assert.deepEqual(await ids(), postedBefore, "o dia da volta não entra no livro no próprio ato");
    assert.equal(await c.inAuction(), false);
    assert.equal(await c.status(), "ACTIVE_CUSTODY");
    assert.deepEqual(await c.suspensions(), [{ from: start, to: PAY }], "o período sem diária vai até o registro");
    for (const when of [PAY, at("2026-12-24T10:00")]) {
      assert.equal(await c.sweep(when), 0, "nenhuma diária nasce depois de quitado");
      assert.equal(await c.due(when), 0);
    }
  });
}

test("T-16 em preparação, pagamento anterior ao início do período sem diária: recebe e o veículo fica até quitar o resto", async () => {
  const w = await openWorld("2026-12-12T09:00");
  const start = at("2026-12-18T10:00");
  const c = counter(w);
  await c.sweep(start);
  await addLot(w.tenantId, w.processId);
  await prepareAuction(w, start);
  // Até 16/12 são 4 diárias; faltam as 2 até a preparação.
  await c.pay("400.00", "2026-12-16");
  assert.equal(await c.inAuction(), true);
  assert.equal(await c.status(), "AUCTION_PREP");
  assert.deepEqual(await c.suspensions(), [{ from: start, to: undefined }]);
  assert.equal(await c.sweep(), 2);
  await c.pay("100.00", "2026-12-22");
  assert.equal(await c.inAuction(), false);
  assert.equal(await c.status(), "ACTIVE_CUSTODY");
  assert.equal(await c.sweep(), 0);
  assert.equal(await c.due(), 0);
});

for (const missingDay of [true, false]) {
  test(`T-17 acerto de valor zero com dinheiro já pago: ${missingDay ? "falta diária a lançar, fica no leilão" : "nada devido, sai do leilão"}`, async () => {
    const w = await openWorld("2026-12-20T09:00");
    const dayOne = at("2026-12-21T10:00");
    await w.service.accrueProcess(w.tenantId, w.processId, dayOne);
    const repo = getMemoryChargeRepositoryForTests();
    const lines = await repo.listCharges({ tenantId: w.tenantId, processId: w.processId });
    const removal = lines.find((line) => line.kind === "REMOVAL")!;
    const [daily, ...others] = lines.filter((line) => line.kind === "DAILY");
    assert.equal(others.length, 0, "uma diária lançada");
    await w.service.settle(w.who, w.processId, {
      client_action_id: randomUUID(), amount: "200.00", account_id: w.accountId, payment_method: "pix", charge_ids: [removal.id], occurred_at: dayOne.toISOString(),
    }, dayOne);
    await w.service.createManual(w.who, w.processId, {
      kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00", adjustment_of_charge_id: daily!.id, description: "Dispensa autorizada",
    });
    await addLot(w.tenantId, w.processId);
    const when = missingDay ? PAY : dayOne;
    const act = await w.service.settle(w.who, w.processId, { client_action_id: randomUUID(), amount: "0.00", occurred_at: when.toISOString() }, when);
    assert.equal(act.kind, "reconciliation");
    assert.equal(await hasActiveLot(w.tenantId, w.processId), missingDay);
    const dailies = (await repo.listCharges({ tenantId: w.tenantId, processId: w.processId })).filter((line) => line.kind === "DAILY");
    assert.equal(dailies.length, missingDay ? 2 : 1, "o acerto lança no próprio ato a diária devida com tarifa");
    assert.equal((await w.service.accrueProcess(w.tenantId, w.processId, when)).accrued, 0, "a varredura não duplica a diária do acerto");
  });
}

test("T-07 a retirada à mão marca o lote e mantém as recusas", async () => {
  resetAll();
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Sem id", completedAt: at("2026-12-01T09:00"), actorId: undefined });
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