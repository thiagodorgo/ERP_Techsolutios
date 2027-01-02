import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { returnErrorMessage } from "../frontend/src/modules/patios/auction/auction-return.adapter.js";

import { auctionDailyStop } from "../src/modules/auction/auction-daily-stop.js";
import { AuctionResultDifferenceService } from "../src/modules/auction/auction-result-difference.service.js";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import { InMemoryAuctionRepository, type AuctionSaleAccrual } from "../src/modules/auction/auction.repository.js";
import type { AuctionOutcome, AuctionResultDifferenceDecision } from "../src/modules/auction/auction.types.js";
import { dailyNetCents } from "../src/modules/charging/charge.repository.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { toCustodyEventDto } from "../src/modules/impound/impound.dto.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";

const entry = new Date("2026-01-01T15:00:00.000Z");
const atDay = (day: number) => new Date(entry.getTime() + day * 86_400_000);
const early = "2026-01-02";
const late = "2026-01-06";
const stop = (auctionOn: string) => auctionDailyStop({ auctionOn, timezone: "America/Sao_Paulo" });

async function scenario(afterAccrual?: (processId: string) => void) {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const eventId = randomUUID();
  const profileId = randomUUID();
  const serviceCatalogId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const book = getMemoryChargeRepositoryForTests();
  const chargeService = createMemoryChargeService();
  const accrue: AuctionSaleAccrual = (tenant, id, cutoff, actor, excluded) =>
    chargeService.accrueProcess(tenant, id, cutoff, actor, undefined, excluded);
  const repository = new InMemoryAuctionRepository(impound, async () => false, undefined, undefined, {
    repository: book,
    accrue: async (tenant, id, cutoff, actor) => {
      const result = await accrue(tenant, id, cutoff, actor);
      afterAccrual?.(id);
      return result;
    },
  });
  book.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: serviceCatalogId,
  });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId, name: "Diária", billingMode: "DAILY",
    unitPrice: 40.37, currency: "BRL", origin: "test", status: "active",
  });

  const decision: AuctionResultDifferenceDecision = { decision: "confirm", reason: "Corrigir a planilha", actorId, occurredAt: atDay(6) };
  async function vehicle() {
    return impound.openFromRemovalAtomic({
      tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Sem placa", completedAt: entry,
    });
  }
  async function propose(process: Awaited<ReturnType<typeof vehicle>>, from: AuctionOutcome, day: string,
    proposed?: { outcome: AuctionOutcome; soldAmount?: string; winnerRef?: string; saleNoteReference?: string }) {
    const processId = process.id;
    const to = from === "SOLD" ? "DESERTED" : "SOLD";
    impound.seedProcessForTests({
      ...process, enteredAt: entry, status: from === "SOLD" ? "AUCTIONED" : "ACTIVE_CUSTODY",
      frozenAt: from === "SOLD" ? stop(day) : undefined,
    });
    book.setTimezoneForTests(tenantId, processId, "America/Sao_Paulo");
    const soldAmount = from === "SOLD" ? "100.00" : undefined;
    repository.seedAttemptForTests({
      id: randomUUID(), tenantId, processId, roundNumber: 1, outcome: from, soldAmount, auctionedOn: day,
      createdAt: entry, updatedAt: entry,
    });
    return repository.createPending({
      tenantId, processId, eventId, roundNumber: 1, saved: { outcome: from, soldAmount },
      proposed: proposed ?? { outcome: to, soldAmount: to === "SOLD" ? "120.00" : undefined },
      changedFields: ["outcome", "sold_amount"], proposedAt: atDay(5),
    });
  }
  const ledger = (id: string) => book.listCharges({ tenantId, processId: id });
  const snapshot = async (id: string) => ({
    ledger: await ledger(id),
    custody: await impound.readChainSnapshot(tenantId, id),
    process: await impound.findProcessById(tenantId, id),
    auction: await repository.getState(tenantId, id),
  });
  const pending = () => repository.listPendingByEvent(tenantId, eventId);
  const net = async (id: string) => {
    const lines = await ledger(id);
    return lines.filter((line) => line.kind === "DAILY").map((line) => dailyNetCents(line.id, lines));
  };
  const service = new AuctionResultDifferenceService(repository, { processYard: async () => undefined });
  const confirm = (ids: string[]) => service.decide({ tenantId, userId: actorId }, eventId, undefined, {
    differenceIds: ids, decision: "confirm", reason: decision.reason,
  });
  return { tenantId, actorId, eventId, impound, book, repository, vehicle, propose, accrue, decision, snapshot, pending, ledger, net, confirm };
}

test("CA-E08 falha depois de gravar diárias desfaz a troca toda e a repetição lança uma vez", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: atDay(6) });
  const injected = new Error("falha injetada após gravar diária");
  let failOn: string | undefined;
  const f = await scenario((id) => { if (id === failOn) throw injected; });
  const vehicles = [await f.vehicle(), await f.vehicle()].sort((a, b) => a.id.localeCompare(b.id));
  const first = await f.propose(vehicles[0]!, "DESERTED", early);
  const second = await f.propose(vehicles[1]!, "SOLD", early);
  await f.accrue(f.tenantId, first.processId, atDay(4), f.actorId);
  await f.accrue(f.tenantId, second.processId, atDay(4), f.actorId);
  const before = await Promise.all([first, second].map((row) => f.snapshot(row.processId)));

  failOn = second.processId;
  await assert.rejects(f.confirm([second.id, first.id]), (error) => error === injected);
  assert.deepEqual(await Promise.all([first, second].map((row) => f.snapshot(row.processId))), before);
  assert.deepEqual((await f.pending()).map((row) => row.id), [first.id, second.id]);

  failOn = undefined;
  await f.confirm([second.id, first.id]);
  assert.deepEqual(await f.net(first.processId), [4037, 0, 0, 0]);
  assert.deepEqual(await f.net(second.processId), Array(6).fill(4037));
  assert.deepEqual(await f.pending(), []);
  const after = await Promise.all([first, second].map((row) => f.snapshot(row.processId)));
  await assert.rejects(f.confirm([first.id, second.id]), { reason: "result_difference_not_pending" });
  assert.deepEqual(await Promise.all([first, second].map((row) => f.snapshot(row.processId))), after);
});

test("CA-E08 corte anterior estorna o líquido em centavos e preserva o histórico", async () => {
  const f = await scenario();
  const row = await f.propose(await f.vehicle(), "DESERTED", early);
  await f.accrue(f.tenantId, row.processId, atDay(4), f.actorId);
  const before = await f.ledger(row.processId);
  await f.repository.decideAllTx([row], f.decision);
  const after = await f.ledger(row.processId);
  assert.deepEqual(after.filter((line) => line.kind === "DAILY"), before);
  assert.deepEqual(after.filter((line) => line.kind === "ADJUSTMENT").map((line) => line.totalAmount), ["-40.37", "-40.37", "-40.37"]);
  assert.deepEqual(await f.net(row.processId), [4037, 0, 0, 0]);
  assert.deepEqual((await f.snapshot(row.processId)).process?.frozenAt, stop(early));
});

test("CA-E08 corte posterior lança só a cobertura faltante e duas confirmações gravam uma vez", async () => {
  const f = await scenario();
  const row = await f.propose(await f.vehicle(), "DESERTED", late);
  await f.accrue(f.tenantId, row.processId, atDay(3), f.actorId);
  const outcomes = await Promise.allSettled([
    f.repository.decideAllTx([row], f.decision),
    f.repository.decideAllTx([row], f.decision),
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["fulfilled", "rejected"]);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  assert.equal(rejected?.reason.reason, "result_difference_not_pending");
  assert.deepEqual(await f.net(row.processId), Array(5).fill(4037));
  const snapshot = await f.snapshot(row.processId);
  assert.deepEqual(snapshot.process?.frozenAt, stop(late));
  assert.equal(snapshot.custody?.events.filter((event) => event.type === "AUCTION_RESULT_CORRECTED").length, 1);
});

test("CA-E08 diária paga posterior ao corte mantém processo, razão e diferença intactos", async () => {
  const f = await scenario();
  const row = await f.propose(await f.vehicle(), "DESERTED", early);
  await f.accrue(f.tenantId, row.processId, atDay(4), f.actorId);
  const paid = (await f.ledger(row.processId)).at(-1)!;
  await f.book.settleProcess({
    tenantId: f.tenantId, processId: row.processId, actorId: f.actorId,
    occurredAt: atDay(4), estornos: [], onlyChargeIds: [paid.id],
  });
  const before = await f.snapshot(row.processId);
  assert.equal(before.ledger.at(-1)?.totalAmount, "40.37");
  assert.deepEqual(before.ledger.at(-1)?.settledAt, atDay(4));
  await assert.rejects(f.repository.decideAllTx([row], f.decision), { reason: "auction_daily_reversal_blocked" });
  assert.deepEqual(await f.snapshot(row.processId), before);
  assert.deepEqual((await f.pending()).map((item) => item.id), [row.id]);
});

// Entrada corrigida depois do leilão encerrado prende a data antiga para a cobrança. Desfazer a venda reabre a passagem:
// a data presa sai, e cada dia da permanência corrigida fica cobrado uma vez, nem a mais nem a menos.
for (const [label, correctedDay, expected] of [
  ["mais tarde", 2, [0, 0, 4037, 4037, 4037, 4037]],
  ["mais cedo", -2, Array(8).fill(4037)],
] as const) {
  test(`CA-E08 venda encerrada com entrada corrigida para ${label} solta a data presa e acerta as diárias`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: atDay(6) });
    const f = await scenario();
    const row = await f.propose(await f.vehicle(), "SOLD", late);
    await f.accrue(f.tenantId, row.processId, atDay(5), f.actorId);
    const impound = getMemoryImpoundRepositoryForTests();
    const sold = (await impound.findProcessById(f.tenantId, row.processId))!;
    impound.seedProcessForTests({
      ...sold, status: "AUCTION_CLOSED", enteredAt: atDay(correctedDay), billingEntryLockedAt: atDay(5), billingEnteredAt: entry,
    });
    await f.confirm([row.id]);
    const process = (await impound.findProcessById(f.tenantId, row.processId))!;
    assert.deepEqual([process.status, process.frozenAt, process.billingEntryLockedAt, process.billingEnteredAt], ["LOTTED", undefined, undefined, undefined]);
    assert.deepEqual((await f.net(row.processId)).sort(), [...expected].sort());
  });
}

test("valor da venda corrigida some da linha do tempo de quem não vê valores", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: atDay(6) });
  const f = await scenario();
  const row = await f.propose(await f.vehicle(), "DESERTED", late);
  await f.accrue(f.tenantId, row.processId, atDay(3), f.actorId);
  await f.confirm([row.id]);
  const event = (await f.snapshot(row.processId)).custody!.events.find((item) => item.type === "AUCTION_RESULT_CORRECTED")!;
  type Sides = { from: unknown; to: unknown };
  const sides = (payload: unknown) => { const { from, to } = payload as Sides; return { from, to }; };
  const hidden = { from: { outcome: "DESERTED", sold_amount: null }, to: { outcome: "SOLD", sold_amount: null } };
  assert.deepEqual(sides(toCustodyEventDto(event).payload), hidden);
  assert.deepEqual(sides(toCustodyEventDto(event, true).payload), hidden, "ver a cobrança não abre o valor da venda");
  assert.deepEqual(sides(toCustodyEventDto(event, false, true).payload), { ...hidden, to: { outcome: "SOLD", sold_amount: "120.00" } });
});

// LEILAO-DIARIA-REGRAS, Fatia C: a venda vigente da rodada 3 não pertence à correção da rodada 1.
for (const [label, proposed] of [
  ["T-C1 sem lance", { outcome: "DESERTED" as const }],
  ["T-C2 valor", { outcome: "SOLD" as const, soldAmount: "150.00" }],
  ["T-C2 arrematante", { outcome: "SOLD" as const, soldAmount: "100.00", winnerRef: "Outro" }],
  ["T-C2 nota", { outcome: "SOLD" as const, soldAmount: "100.00", saleNoteReference: "NF-outra" }],
] as const) {
  test(`${label} · CA-C1/C2 rodada superada recusa 409 e preserva inclusive diárias no dia 20`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: atDay(20) });
    const f = await scenario();
    const vehicle = await f.vehicle();
    const row = await f.propose(vehicle, "SOLD", "2026-01-11", proposed);
    await f.accrue(f.tenantId, vehicle.id, atDay(10), f.actorId);
    for (const [roundNumber, outcome, soldAmount] of [[2, "NO_PAYMENT", undefined], [3, "SOLD", "300.00"]] as const) {
      f.repository.seedAttemptForTests({ id: randomUUID(), tenantId: f.tenantId, processId: vehicle.id,
        roundNumber, outcome, soldAmount, auctionedOn: "2026-01-13", createdAt: atDay(12), updatedAt: atDay(12) });
    }
    f.impound.seedProcessForTests({ ...vehicle, enteredAt: entry, status: "AUCTIONED", frozenAt: stop("2026-01-13") });
    await f.accrue(f.tenantId, vehicle.id, atDay(12), f.actorId);
    assert.equal((await f.net(vehicle.id)).length, 12);
    const before = structuredClone({ product: await f.snapshot(vehicle.id), pending: await f.pending() });
    await assert.rejects(f.confirm([row.id]), { statusCode: 409, reason: "vehicle_moved_on" });
    assert.deepEqual({ product: await f.snapshot(vehicle.id), pending: await f.pending() }, before);
    await f.accrue(f.tenantId, vehicle.id, atDay(20), f.actorId);
    assert.deepEqual({ product: await f.snapshot(vehicle.id), pending: await f.pending() }, before);
  });
}

for (const [label, from, proposed] of [
  ["vendido para sem lance", "SOLD", { outcome: "DESERTED" }],
  ["sem lance para vendido", "DESERTED", { outcome: "SOLD", soldAmount: "150.00" }],
  ["valor", "SOLD", { outcome: "SOLD", soldAmount: "150.00" }],
  ["arrematante", "SOLD", { outcome: "SOLD", soldAmount: "100.00", winnerRef: "Outro" }],
  ["nota", "SOLD", { outcome: "SOLD", soldAmount: "100.00", saleNoteReference: "NF-outra" }],
] as const) {
  test(`T-C4 · CA-C4 última rodada aceita ${label}`, async () => {
    const f = await scenario();
    const row = await f.propose(await f.vehicle(), from, early, proposed);
    await f.confirm([row.id]);
    assert.equal((await f.repository.listByIds(f.tenantId, [row.id]))[0]?.status, "CONFIRMED");
    const attempt = (await f.repository.getState(f.tenantId, row.processId))!.attempts[0]!;
    assert.equal(attempt.outcome, proposed.outcome);
    assert.equal(attempt.soldAmount, "soldAmount" in proposed ? proposed.soldAmount : undefined);
    assert.equal(attempt.winnerRef, "winnerRef" in proposed ? proposed.winnerRef : undefined);
    assert.equal(attempt.saleNoteReference, "saleNoteReference" in proposed ? proposed.saleNoteReference : undefined);
  });
}

test("T-C3 · rejeitar diferença superada continua permitido", async () => {
  const f = await scenario();
  const row = await f.propose(await f.vehicle(), "SOLD", early);
  f.repository.seedAttemptForTests({ id: randomUUID(), tenantId: f.tenantId, processId: row.processId,
    roundNumber: 2, outcome: "NO_PAYMENT", createdAt: atDay(3), updatedAt: atDay(3) });
  const before = structuredClone(await f.snapshot(row.processId));
  await f.repository.decideAllTx([row], { ...f.decision, decision: "reject" });
  assert.deepEqual(await f.snapshot(row.processId), before);
  assert.equal((await f.repository.listByIds(f.tenantId, [row.id]))[0]?.status, "REJECTED");
});

for (const newer of ["nenhum", "não pagou", "revenda"] as const) {
  const superseded = newer !== "nenhum";
  test(`T-C7 · CA-C7 importação após ${newer}: ${superseded ? "superada não cria pendência" : "última rodada cria pendência"}`, async (t) => {
    const f = await scenario();
    const row = await f.propose(await f.vehicle(), "SOLD", early);
    await f.repository.decideAllTx([row], { ...f.decision, decision: "reject" });
    if (superseded) {
      f.repository.seedAttemptForTests({ id: randomUUID(), tenantId: f.tenantId, processId: row.processId,
        roundNumber: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1, createdAt: atDay(3), updatedAt: atDay(3) });
      if (newer === "revenda") {
        f.repository.seedAttemptForTests({ id: randomUUID(), tenantId: f.tenantId, processId: row.processId,
          roundNumber: 3, outcome: "SOLD", soldAmount: "300.00", createdAt: atDay(4), updatedAt: atDay(4) });
      }
    }
    // Só as portas de leitura do evento/lote são semeadas; importação, comparação e criação são reais.
    t.mock.method(f.repository, "getEvent", async () => ({ id: f.eventId, tenantId: f.tenantId, status: "PUBLISHED" }));
    t.mock.method(f.repository, "findActiveLotInEvent", async () => ({ processId: row.processId }));
    const differences = new AuctionResultDifferenceService(f.repository, { processYard: async () => undefined });
    const service = new AuctionService(f.repository, f.impound, async () => undefined, async () => [],
      async () => undefined, async () => false, async () => ({ examined: true, accrued: 0, errors: 0 }),
      async () => undefined, async () => true, async () => true, undefined,
      { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] },
      undefined, undefined, undefined, undefined, differences);
    const result = await service.importResults({ tenantId: f.tenantId, userId: f.actorId, roles: ["manager"], permissions: ["auction:record_result", "impound:transition"] }, f.eventId, {
      content: `outcome,round_number,sold_amount,process_id\nSOLD,1,150.00,${row.processId}\n`,
    });
    assert.equal(result.status, "PARTIAL");
    assert.equal((result.rows[0] as { code: string }).code, "RESULT_DIFFERS", JSON.stringify(result));
    assert.equal((await f.pending()).length, superseded ? 0 : 1);
    if (superseded) assert.match(result.rows[0]!.reason!, /Há resultado mais novo para este veículo\./);
  });
}

test("N3-a · só não pagou depois, sem revenda, recusa correção em memória sem alterar o retrato", async () => {
  const f = await scenario();
  const vehicle = await f.vehicle();
  const row = await f.propose(vehicle, "SOLD", early, { outcome: "SOLD", soldAmount: "150.00" });
  f.repository.seedAttemptForTests({ id: randomUUID(), tenantId: f.tenantId, processId: row.processId,
    roundNumber: 2, outcome: "NO_PAYMENT", defaultedSaleRound: 1, createdAt: atDay(3), updatedAt: atDay(3) });
  f.impound.seedProcessForTests({ ...vehicle, enteredAt: entry, status: "ACTIVE_CUSTODY", frozenAt: undefined });
  const before = structuredClone({ product: await f.snapshot(row.processId), pending: await f.pending() });
  await assert.rejects(f.confirm([row.id]), { statusCode: 409, reason: "vehicle_moved_on" });
  assert.deepEqual({ product: await f.snapshot(row.processId), pending: await f.pending() }, before);
});

for (const kind of ["manual", "quitação automática"] as const) {
  test(`P-LEILAO-MEMORIA-RETIRADA-SEM-DESFAZER · ${kind}: transição recusada preserva suspensão`, async (t) => {
    const f = await scenario();
    const vehicle = await f.vehicle();
    f.impound.seedProcessForTests({ ...vehicle, enteredAt: entry, status: "AUCTION_ELIGIBLE", frozenAt: atDay(1) });
    await f.impound.openDailySuspension(f.tenantId, vehicle.id, atDay(1), "AUCTION");
    const before = structuredClone({ process: await f.impound.findProcessById(f.tenantId, vehicle.id),
      periods: await f.impound.listDailySuspensions(f.tenantId, vehicle.id) });
    const injected = new Error("transição recusada");
    t.mock.method(f.impound, "applyTransition", async () => { throw injected; });
    const input = { tenantId: f.tenantId, processId: vehicle.id, actorId: f.actorId, occurredAt: atDay(3) };
    await assert.rejects(kind === "manual"
      ? f.repository.withdrawSettledAtomic({ ...input, expectedFrom: "AUCTION_ELIGIBLE" })
      : f.repository.withdrawAfterFullSettlementAtomic(input), error => error === injected);
    assert.deepEqual({ process: await f.impound.findProcessById(f.tenantId, vehicle.id),
      periods: await f.impound.listDailySuspensions(f.tenantId, vehicle.id) }, before);
  });
}

test("T-C-notas · falta de pagamento informa que usa a rodada seguinte", () => {
  for (const reason of ["default_round_not_new", "auction_round_conflict", "auction_reading_stale"]) {
    assert.match(returnErrorMessage(reason, 409), /rodada seguinte/);
  }
});

test("T-C-notas · venda encerrada na planilha recebe mensagem em português", async (t) => {
  const f = await scenario();
  const vehicle = await f.vehicle();
  await f.propose(vehicle, "SOLD", early);
  f.impound.seedProcessForTests({ ...vehicle, enteredAt: entry, status: "AUCTION_CLOSED", frozenAt: stop(early) });
  t.mock.method(f.repository, "getEvent", async () => ({ id: f.eventId, tenantId: f.tenantId, status: "PUBLISHED" }));
  t.mock.method(f.repository, "findActiveLotInEvent", async () => ({ processId: vehicle.id }));
  const service = new AuctionService(f.repository, f.impound, async () => undefined, async () => [],
    async () => undefined, async () => false, async () => ({ examined: true, accrued: 0, errors: 0 }),
    async () => undefined, async () => true, async () => true, undefined,
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] });
  const result = await service.importResults({ tenantId: f.tenantId, userId: f.actorId, roles: ["manager"], permissions: ["auction:record_result", "impound:transition"] }, f.eventId, {
    content: `outcome,round_number,process_id\nNO_PAYMENT,2,${vehicle.id}\n`,
  });
  assert.equal(result.status, "PARTIAL");
  assert.equal((result.rows[0] as { reason: string }).reason,
    "A venda deste veículo já foi encerrada. Confira o processo antes de enviar outro resultado.");
});
