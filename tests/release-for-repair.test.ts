import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createChargeServiceWithResolver,
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { buildAccrualParams, summarizeAccrual } from "../src/modules/charging/charge.accrual.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { verifyChain } from "../src/modules/impound/impound.hashchain.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import { setMemoryReleaseCarrierVehiclesForTests } from "../src/modules/release/release.repository.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { parseRepairDeadline } from "../src/modules/release/release.validators.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import type { DailyCap, DailyModel, ProfileScope } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

test("prazo de reapresentação aceita até o fim do 60º dia no fuso do pátio", () => {
  const now = new Date("2026-12-30T13:00:00Z");
  assert.equal(parseRepairDeadline("2027-02-28", now, "America/Manaus").toISOString(), "2027-03-01T03:59:59.999Z");
  assert.equal(parseRepairDeadline("2027-03-01T03:59:59Z", now, "America/Manaus").toISOString(), "2027-03-01T03:59:59.000Z");
  assert.throws(() => parseRepairDeadline("2027-03-01", now, "America/Manaus"), { statusCode: 422 });
  assert.throws(() => parseRepairDeadline("2027-02-30", now, "America/Manaus"), { statusCode: 400 });
});

// B-LEG-M03-04a: o ato de quitação passou a exigir corpo completo (conta + meio + valor + client_action_id).
// Helper de reparo: quita INTEGRALMENTE o devido do processo com conta caixa criada na hora (memória).
async function quitFull(
  charge: ReturnType<typeof createMemoryChargeService>,
  tenantId: string,
  processId: string,
  who: ReleaseActorContext,
) {
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: `Caixa do balcão ${randomUUID()}`,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id); // GRV-PI CA-05: só arranjo
  return charge.settle(who, processId, {
    account_id: account.id,
    payment_method: "cash",
    amount: ((due?.dueCents ?? 0) / 100).toFixed(2),
    client_action_id: randomUUID(),
  });
}
const MS_PER_DAY = 86_400_000;

type Ctx = { tenantId: string; processId: string; profileId: string; dailyServiceCatalogId: string; spotId?: string };

function actor(tenantId: string): ReleaseActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "impound:allocate", "release:process", "release:approve", "charging:settle"],
  };
}

async function reset(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  return randomUUID();
}

// Cria um processo em ACTIVE_CUSTODY (openFromRemovalAtomic→RECEPTION→ACTIVE_CUSTODY), com perfil de charging
// (scope/model/cap + dailyServiceCatalogId p/ o motor de diárias) e requisitos de liberação. Opcional: ocupa 1 vaga.
async function makeActiveProcess(
  tenantId: string,
  options: {
    t0: Date;
    scope?: ProfileScope;
    model?: DailyModel;
    dailyDateMidnightRule?: boolean;
    dailyDateOvernightRule?: boolean;
    cap?: DailyCap;
    requirements?: ReadonlyArray<{ code: string; label: string; required: boolean }>;
    withSpot?: boolean;
  },
): Promise<Ctx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: options.t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId: tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: options.t0, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: options.scope ?? "PUBLIC_AGREEMENT",
    model: options.model ?? "ROLLING_24H",
    dailyDateMidnightRule: options.dailyDateMidnightRule,
    dailyDateOvernightRule: options.dailyDateOvernightRule,
    cap: options.cap ?? "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, options.requirements ?? []);

  let spotId: string | undefined;
  if (options.withSpot) {
    const yard = getMemoryYardRepositoryForTests();
    const y = await yard.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
    const area = await yard.createArea({ tenantId, yardId: y.id, kind: "BLOCK", name: "Q1" });
    const spot = await yard.createSpot({ tenantId, areaId: area.id, code: "S-1" });
    await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: new Date() });
    spotId = spot.id;
  }
  return { tenantId, processId: process.id, profileId, dailyServiceCatalogId, spotId };
}

async function seedMemoryTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId,
    name: "Diária",
    billingMode: "DAILY", unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
}

async function addRemoval(tenantId: string, processId: string, amount = "150.00"): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    occurredAt: new Date(),
  });
}

function makeTariff(unitPrice: number): Tariff {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId: "tenant",
    priceTableId: randomUUID(),
    name: "Diária",
    unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}
const fixedResolver = (unitPrice: number): TariffResolver => async () => makeTariff(unitPrice);

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `expected reason ${reason}`);
}

async function expectStatusReason(promise: Promise<unknown>, statusCode: number, reason: string): Promise<void> {
  await assert.rejects(
    promise,
    (error: unknown) => {
      const e = error as { statusCode?: number; reason?: string };
      return e.statusCode === statusCode && e.reason === reason;
    },
    `expected ${statusCode}/${reason}`,
  );
}

// Prepara o dossiê FOR_REPAIR (montar) + aprovação da autoridade e dispara a SAÍDA. Espelha o fluxo do console:
// for-repair/start (monta) → release/approve (release:approve) → for-repair/start (transiciona).
async function exitForRepair(
  release: ReturnType<typeof createMemoryReleaseService>,
  who: ReleaseActorContext,
  processId: string,
  opts: { recipientName?: string; deadlineDays?: number } = {},
): Promise<{ readonly view: import("../src/modules/release/release.types.js").ReleaseView; readonly transitioned: boolean }> {
  const deadline = new Date(Date.now() + (opts.deadlineDays ?? 30) * MS_PER_DAY);
  await release.startForRepair(who, processId, {
    repair_deadline: deadline.toISOString(),
    ...(opts.recipientName ? { recipient_name: opts.recipientName } : {}),
  });
  await release.approve(who, processId, { authority_reference: "OFICIO-REP-2026-01", ...(await attachReleaseDocument(who, processId)) });
  return release.startForRepair(who, processId, {});
}

test("B05-D01: comprovante usa a saída gravada sem consumar a liberação nem alterar a volta das diárias", async (t) => {
  const departure = new Date("2026-12-30T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: departure });
  const tenantId = await reset();
  const t0 = new Date(departure.getTime() - 2 * MS_PER_DAY - 3_600_000);
  const ctx = await makeActiveProcess(tenantId, { t0, withSpot: true });
  const release = createMemoryReleaseService();
  const who = actor(tenantId);
  const chargeRepo = getMemoryChargeRepositoryForTests();
  const engine = createChargeServiceWithResolver(fixedResolver(10));
  assert.equal((await engine.accrueProcess(tenantId, ctx.processId, departure)).accrued, 2);

  const exited = await exitForRepair(release, who, ctx.processId, { recipientName: "Transportadora Silva", deadlineDays: 30 });
  assert.equal(exited.transitioned, true);
  assert.equal(exited.view.release.status, "AUTHORIZED", "dossiê permanece AUTHORIZED (ativo até o retorno)");
  assert.equal(exited.view.release.kind, "FOR_REPAIR");

  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "RELEASED_FOR_REPAIR");
  const termActor = { ...who, userId: who.userId! };
  const beforeRead = await getMemoryImpoundRepositoryForTests().listEvents(tenantId, ctx.processId);
  const releaseBeforeRead = structuredClone(await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, ctx.processId));
  const chargesBeforeRead = structuredClone(await chargeRepo.listCharges({ tenantId, processId: ctx.processId }));
  const term = await release.getTerm(termActor, ctx.processId);
  assert.equal(term.amount.releasedAt, departure.toISOString());
  assert.equal(exited.view.release.releasedAt, undefined, "a saída temporária não preenche released_at");
  assert.equal(process?.frozenAt, undefined, "a saída temporária não congela a custódia");
  assert.deepEqual(await getMemoryImpoundRepositoryForTests().listEvents(tenantId, ctx.processId), beforeRead, "imprimir só lê");
  assert.deepEqual(await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, ctx.processId), releaseBeforeRead, "imprimir não altera a liberação gravada");
  assert.deepEqual(await chargeRepo.listCharges({ tenantId, processId: ctx.processId }), chargesBeforeRead, "imprimir não altera o livro de cobranças");

  // vaga liberada:
  const spots = await getMemoryYardRepositoryForTests().listSpotsByYard({ tenantId, yardId: process!.yardId! });
  assert.equal(spots.find((spot) => spot.id === ctx.spotId)?.status, "FREE", "vaga liberada na saída p/ reparo");

  t.mock.timers.tick(3 * MS_PER_DAY);
  assert.equal((await release.getTerm(termActor, ctx.processId)).amount.releasedAt, departure.toISOString(), "reimpressão usa a saída já registrada");
  assert.equal((await engine.accrueProcess(tenantId, ctx.processId, new Date())).accrued, 0, "período fora do pátio sem diárias");
  await release.returnFromRepair(who, ctx.processId);
  assert.equal((await engine.accrueProcess(tenantId, ctx.processId, new Date())).accrued, 0, "sem lançamento retroativo na volta");
  t.mock.timers.tick(MS_PER_DAY);
  assert.equal((await engine.accrueProcess(tenantId, ctx.processId, new Date())).accrued, 1, "só o novo período de custódia é cobrado");
  const daily = (await chargeRepo.listCharges({ tenantId, processId: ctx.processId })).filter((charge) => charge.kind === "DAILY");
  assert.equal(daily.length, 3);
  const secondExitAt = new Date();
  const second = await exitForRepair(release, who, ctx.processId, { recipientName: "Pessoa transportadora" });
  assert.equal(second.view.release.releasedAt, undefined);
  assert.equal((await release.getTerm(termActor, ctx.processId)).amount.releasedAt, secondExitAt.toISOString(), "novo ciclo usa o evento da nova saída");
});

test("J1-1a · o retorno começa uma nova contagem de 24 horas e preserva a diária lançada", async (t) => {
  const departure = new Date("2026-12-30T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: departure });
  const tenantId = await reset();
  const hour = 3_600_000;
  const { processId } = await makeActiveProcess(tenantId, { t0: new Date(+departure - 47 * hour) });
  const release = createMemoryReleaseService();
  const who = actor(tenantId);
  const engine = createChargeServiceWithResolver(fixedResolver(10));
  const daily = async () => (await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId }))
    .filter((charge) => charge.kind === "DAILY");
  assert.equal((await engine.accrueProcess(tenantId, processId, departure)).accrued, 1);
  const [original] = await daily();
  await exitForRepair(release, who, processId, { recipientName: "Responsável pelo reparo" });
  t.mock.timers.tick(MS_PER_DAY);
  await release.returnFromRepair(who, processId);
  t.mock.timers.tick(hour);
  assert.equal((await engine.accrueProcess(tenantId, processId, new Date())).accrued, 0);
  t.mock.timers.tick(23 * hour);
  assert.equal((await engine.accrueProcess(tenantId, processId, new Date())).accrued, 1);
  assert.equal((await daily()).find(({ id }) => id === original!.id)?.totalAmount, original!.totalAmount);
});

test("J1-1b · a suspensão anterior e a de reparo terminam independentemente", async (t) => {
  const departure = new Date("2026-12-30T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: departure });
  const tenantId = await reset();
  const impound = getMemoryImpoundRepositoryForTests();
  const release = createMemoryReleaseService();
  const who = actor(tenantId);
  const engine = createChargeServiceWithResolver(fixedResolver(10));
  for (const [suspensionFirst, closeBeforeReturn] of [[true, true], [true, false], [false, true], [false, false]]) {
    const exitAt = new Date();
    const hour = 3_600_000;
    const startedAt = new Date(+exitAt + (suspensionFirst ? -hour : hour));
    const { processId } = await makeActiveProcess(tenantId, { t0: new Date(+exitAt - hour) });
    if (suspensionFirst) {
      assert.equal(await impound.openDailySuspension(tenantId, processId, startedAt, "LEGACY_FREEZE"), true);
    }
    await exitForRepair(release, who, processId, { recipientName: "Responsável pelo reparo" });
    if (!suspensionFirst) {
      t.mock.timers.tick(hour);
      assert.equal(await impound.openDailySuspension(tenantId, processId, startedAt, "LEGACY_FREEZE"), true);
    }
    t.mock.timers.tick(MS_PER_DAY);
    const duringRepair = new Date();
    if (closeBeforeReturn) assert.equal(await impound.closeDailySuspension(tenantId, processId, duringRepair), true);
    t.mock.timers.tick(2 * MS_PER_DAY);
    const returnedAt = new Date();
    assert.equal((await engine.accrueProcess(tenantId, processId, returnedAt)).accrued, 0, "fora do pátio");
    await release.returnFromRepair(who, processId);
    t.mock.timers.tick(MS_PER_DAY);
    const afterReturn = new Date();
    if (!closeBeforeReturn) {
      assert.equal((await engine.accrueProcess(tenantId, processId, afterReturn)).accrued, 0, "a suspensão anterior continua");
      assert.equal(await impound.closeDailySuspension(tenantId, processId, afterReturn), true);
      t.mock.timers.tick(MS_PER_DAY);
    }
    const legacyInterval = [startedAt, closeBeforeReturn ? duringRepair : afterReturn];
    const repairInterval = [exitAt, returnedAt];
    assert.deepEqual((await impound.listDailySuspensions(tenantId, processId)).map(({ from, to }) => [from, to]),
      suspensionFirst ? [legacyInterval, repairInterval] : [repairInterval, legacyInterval]);
    assert.equal((await engine.accrueProcess(tenantId, processId, new Date())).accrued, 1);
  }
});

const repairDailyProfiles = [
  { name: "24 horas corridas", model: "ROLLING_24H" },
  { name: "calendário", model: "CALENDAR" },
  { name: "por data", model: "DATE_BASED" },
  { name: "por data com meia-noite", model: "DATE_BASED", dailyDateMidnightRule: true },
  { name: "por data com pernoite", model: "DATE_BASED", dailyDateOvernightRule: true },
] as const;

for (const profile of repairDailyProfiles) {
  test(`G1 · retorno aguarda 24 horas em ${profile.name}`, async (t) => {
    const departure = new Date("2026-01-31T21:30:00-03:00");
    const returnAt = new Date("2026-02-02T23:45:00-03:00");
    t.mock.timers.enable({ apis: ["Date"], now: departure });
    const tenantId = await reset();
    const { processId } = await makeActiveProcess(tenantId, {
      ...profile, t0: new Date("2026-01-29T22:30:00-03:00"),
    });
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    const charges = getMemoryChargeRepositoryForTests();
    const engine = createChargeServiceWithResolver(fixedResolver(10));
    const daily = async () => (await charges.listCharges({ tenantId, processId })).filter(({ kind }) => kind === "DAILY");
    assert.ok((await engine.accrueProcess(tenantId, processId, departure)).accrued > 0);
    const originalDailies = await daily();

    await exitForRepair(release, who, processId, { recipientName: "Responsável pelo reparo" });
    t.mock.timers.tick(+returnAt - +departure);
    assert.equal((await engine.accrueProcess(tenantId, processId, returnAt)).accrued, 0, "fora do pátio");
    await release.returnFromRepair(who, processId);
    for (const offset of [0, 16 * 60_000, MS_PER_DAY - 1]) {
      const projected = await engine.accrueProcess(tenantId, processId, new Date(+returnAt + offset));
      assert.equal(projected.accrued, 0, `milissegundos desde o retorno: ${offset}`);
    }
    const dueAt = new Date(+returnAt + MS_PER_DAY);
    assert.equal((await engine.accrueProcess(tenantId, processId, dueAt)).accrued, 1);
    assert.equal((await engine.accrueProcess(tenantId, processId, dueAt)).accrued, 0, "repetir a varredura");
    const finalDailies = await daily();
    assert.deepEqual(finalDailies.slice(0, originalDailies.length), originalDailies);
    assert.equal(finalDailies.at(-1)?.periodSeq, originalDailies.length + 1);
  });
}

test("G2 · reparo histórico sem evento de saída conserva o saldo enquanto o veículo está fora", async () => {
  const departure = new Date("2026-01-31T21:30:00-03:00");
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId, { t0: new Date(+departure - 47 * 3_600_000) });
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const engine = createChargeServiceWithResolver(fixedResolver(10));
  assert.equal((await engine.accrueProcess(tenantId, processId, departure)).accrued, 1);
  const before = await charges.listCharges({ tenantId, processId });

  await impound.applyTransition({
    tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", to: "RELEASED_FOR_REPAIR",
    setEnteredAt: false, setFrozenAt: false,
    event: {
      type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "RELEASED_FOR_REPAIR", reason: "released_for_repair" },
      occurredAt: departure, actorId: undefined,
    },
  });
  assert.deepEqual(await impound.listDailySuspensions(tenantId, processId), []);
  assert.deepEqual(await engine.accrueProcess(tenantId, processId, new Date(+departure + 2 * MS_PER_DAY)),
    { examined: true, accrued: 0, errors: 0 });
  assert.deepEqual(await charges.listCharges({ tenantId, processId }), before);
});

for (const billedAway of [0, 2]) {
  test(`G2b · volta do reparo histórico não cobra a ausência (${billedAway} diárias lançadas fora)`, async (t) => {
    const departure = new Date("2026-01-31T21:30:00-03:00");
    t.mock.timers.enable({ apis: ["Date"], now: departure });
    const tenantId = await reset();
    const { processId } = await makeActiveProcess(tenantId, { t0: new Date(+departure - 47 * 3_600_000) });
    const who = actor(tenantId);
    const release = createMemoryReleaseService();
    const impound = getMemoryImpoundRepositoryForTests();
    const charges = getMemoryChargeRepositoryForTests();
    const engine = createChargeServiceWithResolver(fixedResolver(10));
    assert.equal((await engine.accrueProcess(tenantId, processId, departure)).accrued, 1);
    // A versão anterior saía sem registrar a suspensão e podia lançar diária com o veículo fora.
    const suspend = impound.openDailySuspension;
    impound.openDailySuspension = async () => false;
    try {
      await exitForRepair(release, who, processId, { recipientName: "Responsável pelo reparo" });
    } finally {
      impound.openDailySuspension = suspend;
    }
    assert.deepEqual(await impound.listDailySuspensions(tenantId, processId), []);
    t.mock.timers.tick(billedAway * MS_PER_DAY);
    for (let day = 0; day < billedAway; day += 1) {
      await charges.accrueDailyCharge({
        tenantId, processId, periodSeq: day + 2, refDate: `2026-01-${30 + day}`, unitAmount: "10.00", currency: "BRL",
        occurredAt: new Date(),
      });
    }
    const daily = async () => (await charges.listCharges({ tenantId, processId })).filter(({ kind }) => kind === "DAILY");
    const before = await daily();
    assert.equal(before.length, 1 + billedAway);
    t.mock.timers.tick(5 * MS_PER_DAY);
    await release.returnFromRepair(who, processId);
    const returnedAt = Date.now();
    assert.equal((await engine.accrueProcess(tenantId, processId, new Date(returnedAt))).accrued, 0, "na volta");
    assert.deepEqual(await daily(), before, "o que já foi lançado não muda");
    const due = summarizeAccrual(buildAccrualParams((await charges.loadAccrualContext(tenantId, processId))!, new Date(returnedAt)));
    assert.equal(due.nDue, before.length, "a restituição pode começar");
    assert.equal((await engine.accrueProcess(tenantId, processId, new Date(returnedAt + MS_PER_DAY))).accrued, 1);
  });
}

test("G3 · suspensões históricas sobrepostas contam uma vez e permitem iniciar restituição sem diária", async (t) => {
  const now = new Date("2026-02-01T12:01:00-03:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const tenantId = await reset();
  const { processId } = await makeActiveProcess(tenantId, { t0: new Date("2026-01-29T22:30:00-03:00") });
  const impound = getMemoryImpoundRepositoryForTests();
  for (const [from, to] of [
    ["2026-01-30T00:00:00-03:00", "2026-02-01T00:00:00-03:00"],
    ["2026-01-31T00:00:00-03:00", "2026-02-01T12:00:00-03:00"],
  ]) {
    assert.equal(await impound.openDailySuspension(tenantId, processId, new Date(from), "LEGACY_FREEZE"), true);
    assert.equal(await impound.closeDailySuspension(tenantId, processId, new Date(to)), true);
  }

  const charges = getMemoryChargeRepositoryForTests();
  const ctx = await charges.loadAccrualContext(tenantId, processId);
  assert.ok(ctx);
  const due = summarizeAccrual(buildAccrualParams(ctx, now)).nDue;
  t.diagnostic(`nDue com intervalos sobrepostos: ${due}`);
  const engine = createChargeServiceWithResolver(fixedResolver(10));
  assert.equal((await engine.accrueProcess(tenantId, processId, now)).accrued, 0);
  assert.equal((await charges.listCharges({ tenantId, processId })).filter(({ kind }) => kind === "DAILY").length, 0);
  const started = await createMemoryReleaseService().start(actor(tenantId), processId, recipientForStart);
  assert.equal(started.release.kind, "STANDARD");
  assert.equal(due, 0);
  assert.equal(summarizeAccrual(buildAccrualParams(ctx, new Date(+now + MS_PER_DAY))).nDue, 1);
});

// ── (ii) saída bloqueada: sem autoridade / sem recipient / deadline ausente ou > 60d ──────────────────────────────
test("(ii) saída bloqueada: sem autoridade (409) / sem recipient (409) / deadline ausente (400) / deadline >60d (422)", async () => {
  const tenantId = await reset();
  const release = createMemoryReleaseService();
  const who = actor(tenantId);

  // deadline AUSENTE → 400 repair_deadline_invalid (no montar, antes de criar o dossiê).
  const dAbsent = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - MS_PER_DAY) });
  await expectStatusReason(release.startForRepair(who, dAbsent.processId, {}), 400, "repair_deadline_invalid");

  // deadline > 60d → 422 repair_deadline_invalid.
  const dFar = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - MS_PER_DAY) });
  await expectStatusReason(
    release.startForRepair(who, dFar.processId, { repair_deadline: new Date(Date.now() + 70 * MS_PER_DAY).toISOString() }),
    422,
    "repair_deadline_invalid",
  );

  // LOW-3: deadline NO PASSADO → 400 repair_deadline_invalid (prazo de reapresentação no passado é nonsense; a saída
  // não abre — nenhum dossiê FOR_REPAIR é montado).
  const dPast = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - MS_PER_DAY) });
  await expectStatusReason(
    release.startForRepair(who, dPast.processId, { repair_deadline: new Date(Date.now() - 10 * MS_PER_DAY).toISOString() }),
    400,
    "repair_deadline_invalid",
  );
  await expectReason(release.get(who, dPast.processId), "release_not_found"); // saída NÃO abriu

  // sem AUTORIDADE: monta o dossiê (deadline + recipient), NÃO aprova, tenta sair → 409 release_authority_missing.
  const noAuth = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - MS_PER_DAY) });
  await release.startForRepair(who, noAuth.processId, { repair_deadline: new Date(Date.now() + 20 * MS_PER_DAY).toISOString(), recipient_name: "R" });
  await expectStatusReason(release.startForRepair(who, noAuth.processId, {}), 409, "release_authority_missing");

  // sem RECIPIENT: monta (deadline só), aprova, tenta sair → 409 release_recipient_missing.
  const noRecip = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - MS_PER_DAY) });
  await release.startForRepair(who, noRecip.processId, { repair_deadline: new Date(Date.now() + 20 * MS_PER_DAY).toISOString() });
  await release.approve(who, noRecip.processId, { authority_reference: "A-1", ...(await attachReleaseDocument(who, noRecip.processId)) });
  await expectStatusReason(release.startForRepair(who, noRecip.processId, {}), 409, "release_recipient_missing");
});

// ── (iii) retorno → dossiê RETURNED + a liberação padrão passa a poder abrir + realocação de vaga (endpoint existente) ─
test("(iii) retorno: dossiê RETURNED + partial-unique liberado (start padrão abre) + realocação de vaga via endpoint existente", async () => {
  const tenantId = await reset();
  const impound = getMemoryImpoundRepositoryForTests();
  const yard = getMemoryYardRepositoryForTests();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 2 * MS_PER_DAY), withSpot: true });
  await seedMemoryTariff(tenantId, ctx.dailyServiceCatalogId, 40);
  const release = createMemoryReleaseService();
  const who = actor(tenantId);

  await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  // vaga liberada na saída:
  const proc1 = await impound.findProcessById(tenantId, ctx.processId);
  const spotsAfterExit = await yard.listSpotsByYard({ tenantId, yardId: proc1!.yardId! });
  assert.equal(spotsAfterExit.find((s) => s.id === ctx.spotId)?.status, "FREE");

  // retorno:
  const returned = await release.returnFromRepair(who, ctx.processId);
  assert.equal(returned.release.status, "RETURNED", "dossiê marcado RETURNED");
  const proc2 = await impound.findProcessById(tenantId, ctx.processId);
  assert.equal(proc2?.status, "ACTIVE_CUSTODY", "processo retorna a ACTIVE_CUSTODY");
  assert.equal(proc2?.frozenAt, undefined, "retorno NÃO congela");

  // partial-unique liberado: não há mais liberação em curso (RETURNED não é ativa).
  await expectReason(release.get(who, ctx.processId), "release_not_found");

  // realocação de vaga = endpoint EXISTENTE (impound:allocate/assignSpotAtomic) — pode ser vaga diferente.
  const area = await yard.createArea({ tenantId, yardId: proc2!.yardId!, kind: "BLOCK", name: "Q2" });
  const spot2 = await yard.createSpot({ tenantId, areaId: area.id, code: "S-2" });
  await impound.assignSpotAtomic({ tenantId, processId: ctx.processId, spotId: spot2.id, occurredAt: new Date() });
  const spotsAfterRealloc = await yard.listSpotsByYard({ tenantId, yardId: proc2!.yardId! });
  assert.equal(spotsAfterRealloc.find((s) => s.id === spot2.id)?.status, "OCCUPIED", "realocado em vaga diferente");

  // a liberação PADRÃO passa a poder abrir (restituição definitiva pelo caminho do PR-10a):
  const started = await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "R" });
  await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  assert.equal(started.release.status, "IN_PROGRESS");
  assert.equal(started.release.kind, "STANDARD");
});

// ── (iv) DÉBITOS DIFERIDOS: saída SUCEDE com débito ABERTO; a restituição definitiva BLOQUEIA até quitar ───────────
test("(iv) débitos diferidos: saída p/ reparo SUCEDE com débito EM ABERTO (≠ quitação); restituição definitiva BLOQUEIA enquanto o débito segue aberto", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 3_600_000) });
  await seedMemoryTariff(tenantId, ctx.dailyServiceCatalogId, 40);
  await addRemoval(tenantId, ctx.processId, "150.00"); // débito EM ABERTO (não quitado)
  const release = createMemoryReleaseService();
  const charge = createMemoryChargeService();
  const who = actor(tenantId);

  // saída p/ reparo SUCEDE mesmo com o débito aberto (art. 271 §2º ≠ §1º):
  const exited = await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  assert.equal(exited.transitioned, true);
  assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId))?.status, "RELEASED_FOR_REPAIR");
  // o débito continua ABERTO (não dispensado):
  const openState = await charge.getReleaseChargeState(tenantId, ctx.processId);
  assert.equal(openState?.debtsSettled, false, "débito segue EM ABERTO após a saída (nunca dispensado)");

  // restituição DEFINITIVA (reapresentação→padrão) BLOQUEIA enquanto o débito não é quitado:
  await release.returnFromRepair(who, ctx.processId);
  await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "R" });
  await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  await release.approve(who, ctx.processId, { authority_reference: "OFICIO-FINAL", ...(await attachReleaseDocument(who, ctx.processId)) });
  await expectReason(release.consume(who, ctx.processId), "release_debts_unsettled");

  // quitando, a restituição definitiva passa:
  await quitFull(charge, tenantId, ctx.processId, who);
  const consumed = await release.consume(who, ctx.processId);
  assert.equal(consumed.release.status, "COMPLETED");
  assert.equal(consumed.release.settledTotal, "150.00");
});

// ── (v) freeze só na restituição definitiva: frozen_at NULL durante todo o reparo ─────────────────────────────────
test("(v) frozen_at NULL durante todo o reparo (saída + retorno); só o caminho de restituição definitiva (salto A) congela", async () => {
  const tenantId = await reset();
  const impound = getMemoryImpoundRepositoryForTests();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 2 * MS_PER_DAY) });
  await seedMemoryTariff(tenantId, ctx.dailyServiceCatalogId, 40);
  const release = createMemoryReleaseService();
  const who = actor(tenantId);

  await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  assert.equal((await impound.findProcessById(tenantId, ctx.processId))?.frozenAt, undefined, "saída NÃO congela");

  await release.returnFromRepair(who, ctx.processId);
  assert.equal((await impound.findProcessById(tenantId, ctx.processId))?.frozenAt, undefined, "retorno NÃO congela");

  // só a abertura da restituição definitiva (salto A do PR-10a) aplica T_stop:
  await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "R" });
  await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  assert.ok((await impound.findProcessById(tenantId, ctx.processId))?.frozenAt, "T_stop só na restituição definitiva (RELEASE_IN_PROGRESS)");
});

// ── (vi) a restituição definitiva aplica o GATE COMPLETO (I5) reusando o caminho padrão ───────────────────────────
test("(vi) restituição definitiva aplica o gate COMPLETO: consumar sem aprovação → 409 release_authority_missing; com tudo → RELEASED", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, {
    t0: new Date(Date.now() - 2 * MS_PER_DAY),
    requirements: [{ code: "MANUAL_RELEASE_CHECK", label: "Conferência manual", required: true }],
    withSpot: true,
  });
  await seedMemoryTariff(tenantId, ctx.dailyServiceCatalogId, 40);
  await addRemoval(tenantId, ctx.processId, "150.00");
  const release = createMemoryReleaseService();
  const charge = createMemoryChargeService();
  const who = actor(tenantId);

  await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  await release.returnFromRepair(who, ctx.processId);

  // caminho padrão (I5): abre a liberação; o checklist do perfil é snapshot no start.
  const started = await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "R" });
  await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  assert.equal(started.checks.length, 1, "checklist do perfil snapshot na abertura (I9)");
  await quitFull(charge, tenantId, ctx.processId, who);
  await release.setRequirement(who, ctx.processId, { code: "MANUAL_RELEASE_CHECK", satisfied: true });

  // sem aprovação da autoridade → 409 (gate completo aplicado):
  await expectReason(release.consume(who, ctx.processId), "release_authority_missing");

  await release.approve(who, ctx.processId, { authority_reference: "OFICIO-FINAL", ...(await attachReleaseDocument(who, ctx.processId)) });
  const consumed = await release.consume(who, ctx.processId);
  assert.equal(consumed.release.status, "COMPLETED");
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "RELEASED");
});

// ── (vii) cadeia hash permanece valid após saída + retorno + restituição definitiva ──────────────────────────────
test("(vii) verify: cadeia permanece valid após saída p/ reparo + retorno + restituição definitiva", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 2 * MS_PER_DAY) });
  await seedMemoryTariff(tenantId, ctx.dailyServiceCatalogId, 40);
  await addRemoval(tenantId, ctx.processId, "150.00");
  const release = createMemoryReleaseService();
  const charge = createMemoryChargeService();
  const who = actor(tenantId);

  await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  await release.returnFromRepair(who, ctx.processId);
  await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "R" });
  await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  await quitFull(charge, tenantId, ctx.processId, who);
  await release.approve(who, ctx.processId, { authority_reference: "OFICIO-FINAL", ...(await attachReleaseDocument(who, ctx.processId)) });
  await release.consume(who, ctx.processId);

  const snapshot = await getMemoryImpoundRepositoryForTests().readChainSnapshot(tenantId, ctx.processId);
  assert.ok(snapshot);
  const result = verifyChain({ tenantId, processId: ctx.processId, events: snapshot.events, head: snapshot.head, crossAnchors: snapshot.crossAnchors });
  assert.equal(result.valid, true, `cadeia deve permanecer valid (brokenAt=${result.brokenAt?.reason})`);
  // STATUS_CHANGE da saída e do retorno estão na cadeia (append-only):
  const statusReasons = snapshot.events.filter((e) => e.type === "STATUS_CHANGE").map((e) => (e.payload as { reason?: string }).reason);
  assert.ok(statusReasons.includes("released_for_repair"), "STATUS_CHANGE released_for_repair na cadeia");
  assert.ok(statusReasons.includes("returned_from_repair"), "STATUS_CHANGE returned_from_repair na cadeia");
  assert.equal(snapshot.events.filter((e) => e.type === "RELEASE").length, 1, "1 RELEASE (restituição definitiva)");
});

// ── (ix) sem DUPLA saída: processo já RELEASED_FOR_REPAIR → 2ª saída = 409 invalid_transition ──────────────────────
test("(ix) sem dupla saída: com o processo já RELEASED_FOR_REPAIR, a 2ª saída p/ reparo → 409 invalid_transition", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 2 * MS_PER_DAY) });
  const release = createMemoryReleaseService();
  const who = actor(tenantId);

  await exitForRepair(release, who, ctx.processId, { recipientName: "T", deadlineDays: 30 });
  assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId))?.status, "RELEASED_FOR_REPAIR");
  // 2ª tentativa de saída (dossiê FOR_REPAIR ainda AUTHORIZED/ativo) → resolveTransition from===to → invalid_transition.
  await expectStatusReason(release.startForRepair(who, ctx.processId, {}), 409, "invalid_transition");
});

// ── cross-tenant: saída p/ reparo em processo de outro tenant → 404 process_not_found ─────────────────────────────
test("cross-tenant: startForRepair em processo de outro tenant ⇒ 404 process_not_found", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 2 * MS_PER_DAY) });
  const release = createMemoryReleaseService();
  const other = actor(randomUUID());
  await expectReason(release.startForRepair(other, ctx.processId, { repair_deadline: new Date(Date.now() + 20 * MS_PER_DAY).toISOString() }), "process_not_found");
});

// ── T-19 (B-LEG-M01-06a, P-06-1=A) — a saída para reparo tem a mesma trava de transportador do consume ─────────
test("for-repair exit enforces the answered third-party carrier gate atomically", async () => {
  const placa = "ABC1D23";
  const umDia = MS_PER_DAY;
  for (const [cadastro, reason] of [
    [[], "carrier_not_registered"],
    [[{ isActive: false, authorizedUntil: null }], "carrier_not_registered"],
    [[{ isActive: true, authorizedUntil: null }], "carrier_authorization_missing"],
    [[{ isActive: true, authorizedUntil: new Date(Date.now() - 3 * umDia) }], "carrier_authorization_expired"],
    [[{ isActive: true, authorizedUntil: new Date(Date.now() + 3 * umDia) }], null],
  ] as const) {
    const tenantId = await reset();
    const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - umDia) });
    const release = createMemoryReleaseService();
    const repo = getMemoryReleaseRepositoryForTests();
    const who = actor(tenantId);
    const { view } = await release.startForRepair(who, ctx.processId, {
      repair_deadline: new Date(Date.now() + 20 * umDia).toISOString(), recipient_name: "T", transport_mode: "THIRD_PARTY", carrier_plate: placa,
    });
    await release.approve(who, ctx.processId, { authority_reference: "AUT", ...(await attachReleaseDocument(who, ctx.processId)) });
    setMemoryReleaseCarrierVehiclesForTests(cadastro.map((veiculo) => ({ tenantId, id: randomUUID(), plate: placa, ...veiculo })));
    const sairDireto = () => repo.exitForRepairAtomic({ tenantId, processId: ctx.processId, releaseId: view.release.id, expectedFrom: "ACTIVE_CUSTODY", occurredAt: new Date() });
    if (reason) {
      // O gate do serviço e a rechecagem do repositório recusam pelo mesmo motivo, e a custódia não muda.
      await assert.rejects(release.startForRepair(who, ctx.processId, {}), (error: any) => error.statusCode === 409 && error.code === "IMPOUND_GUARD_FAILED" && error.reason === reason);
      await assert.rejects(sairDireto(), (error: any) => error.statusCode === 409 && error.code === "RELEASE_GUARD_FAILED" && error.reason === reason);
      assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId))?.status, "ACTIVE_CUSTODY");
    } else {
      assert.equal((await release.startForRepair(who, ctx.processId, {})).transitioned, true);
    }
  }
  // Conveniado e sem declaração não exigem cadastro nem o contato de quem retira.
  for (const transporte of [{ transport_mode: "CONVENIADO" }, {}]) {
    const tenantId = await reset();
    const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - umDia) });
    const release = createMemoryReleaseService();
    const who = actor(tenantId);
    await release.startForRepair(who, ctx.processId, { repair_deadline: new Date(Date.now() + 20 * umDia).toISOString(), recipient_name: "T", ...transporte });
    await release.approve(who, ctx.processId, { authority_reference: "AUT", ...(await attachReleaseDocument(who, ctx.processId)) });
    assert.equal((await release.startForRepair(who, ctx.processId, {})).transitioned, true);
  }
});
