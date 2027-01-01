import { checkEntryCap, entryCapCases, entryCapDates, shiftDay } from "./helpers/entry-daily-cap.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ChargeService, createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { dailyNetCents, InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { createMemoryResolveTariff, resolveTariff, type TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";

const SP = "America/Sao_Paulo";

for (const days of [100, 179, 180, 181]) {
  for (const discount of [false, true]) {
    test(`T-CAP: antecipar entrada após ${days} dias, ${discount ? "com" : "sem"} desconto`, async (t) => {
      const entry = new Date("2026-01-02T03:00:00.000Z");
      const asOf = new Date(entry);
      asOf.setUTCDate(asOf.getUTCDate() + days - 1);
      t.mock.timers.enable({ apis: ["Date"], now: asOf });
      resetImpoundRuntimeForTests();
      resetChargeRuntimeForTests();

      const tenantId = randomUUID();
      const profileId = randomUUID();
      const impoundRepo = getMemoryImpoundRepositoryForTests();
      const chargeRepo = getMemoryChargeRepositoryForTests();
      chargeRepo.setProfileForTests(tenantId, profileId, {
        scope: "YARD", model: "CALENDAR", cap: "SIX_MONTHS", dailyServiceCatalogId: "svc-daily",
      });
      const process = await impoundRepo.openFromRemovalAtomic({
        tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste",
        unidentifiedReason: "Aguardando vistoria", completedAt: entry, actorId: undefined,
      });
      await impoundRepo.applyTransition({
        tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION",
        setEnteredAt: true, setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: entry, actorId: undefined },
      });
      chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
      await seedDailyTariff(tenantId, "svc-daily", 10);

      const charging = createChargeServiceWithResolver(fixedResolver(10));
      const actor = chargeActor(tenantId);
      const list = () => chargeRepo.listCharges({ tenantId, processId: process.id });
      assert.deepEqual(
        await charging.accrueProcess(tenantId, process.id, asOf),
        { examined: true, accrued: Math.min(days, 180), errors: 0 },
      );
      const original = await list();
      const last = original.find((line) => line.periodSeq === Math.min(days, 180))!;

      const adjustment = discount ? await charging.createManual(
        { ...actor, permissions: ["charging:create", "charging:read"] }, process.id, {
          kind: "ADJUSTMENT", unit_amount: "1.00", total_amount: "-1.00",
          description: "Desconto autorizado", adjustment_of_charge_id: last.id,
        },
      ) : undefined;

      const impound = createMemoryImpoundService();
      const requester: ImpoundActorContext = {
        tenantId, userId: randomUUID(), roles: ["manager"],
        permissions: ["impound:read", "impound:update", "impound:correct_entry_date"],
      };
      const approver: ImpoundActorContext = {
        tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"],
      };
      const correct = async () => {
        await impound.grantLateEntry(approver, { requester_user_id: requester.userId, reason: "Conferência documental" });
        await impound.update(requester, process.id, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" });
      };

      const expectedCount = Math.min(days + 1, 180);
      // No teto, o último dia sai do período e leva o desconto dele: 180 × 10 = 1800,00. Abaixo do teto, ele fica:
      // 101 × 10 − 1 = 1009,00 e 180 × 10 − 1 = 1799,00.
      const discountStays = discount && days < 180;
      const expectedTotal = (expectedCount * 10 - Number(discountStays)).toFixed(2);
      await correct();
      assert.equal((await impoundRepo.findProcessById(tenantId, process.id))?.enteredAt?.toISOString(), "2026-01-01T03:00:00.000Z");

      const corrected = await list();
      const statement = await charging.getStatement(actor, process.id, asOf, asOf.toISOString().slice(0, 10));
      const positiveDailies = (lines: typeof corrected) =>
        lines.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) > 0);
      assert.deepEqual(
        { dailyWithBalance: positiveDailies(corrected).length, total: statement.total },
        { dailyWithBalance: expectedCount, total: expectedTotal },
      );
      assert.deepEqual(statement.projection?.lines, [], "a projeção também respeita as vagas consumidas");
      for (const line of original) assert.deepEqual(corrected.find((other) => other.id === line.id), line);
      if (adjustment) {
        assert.equal(dailyNetCents(last.id, corrected), discountStays ? 900 : 0);
        assert.equal(corrected.find((line) => line.id === adjustment.id)?.totalAmount, "-1.00");
      }

      await correct();
      assert.deepEqual(await charging.accrueProcess(tenantId, process.id, asOf), { examined: true, accrued: 0, errors: 0 });
      assert.deepEqual(await list(), corrected, "repetir a correção e a acumulação preserva o livro");
    });
  }
}

function makeTariff(unitPrice: number): Tariff {
  const now = new Date();
  return { id: randomUUID(), tenantId: "tenant", priceTableId: randomUUID(), name: "Diária", unitPrice, currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: now, updatedAt: now };
}

const fixedResolver = (unitPrice: number): TariffResolver => async () => makeTariff(unitPrice);

function chargeActor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read"] };
}

// Semeia a tarifa real do resolver de memória (usado por createDefaultChargeService no caminho do
// ImpoundService.update) para que a reconciliação da data ANTERIOR consiga acumular as diárias faltantes.
async function seedDailyTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<Tariff> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${serviceCatalogId}`, currency: "BRL", version: 1, status: "published" });
  return getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: priceTable.id, serviceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice, currency: "BRL", origin: "test", status: "active" });
}

// SEG-7-12-01 (VOLTA · dinheiro): a correção da data de entrada DEVE reconciliar as diárias já persistidas.
// Entrada em 01/01 (SP), 5 diárias de R$ 10,00 acumuladas até 06/01; correção da entrada para 04/01 (com
// concessão por aprovador distinto) → o extrato passa a dever 2 diárias (R$ 20,00), não 5 (R$ 50,00).
test("B-LEG-M01-03 (SEG-7-12-01): corrigir a entrada para uma data posterior estorna as diárias sobre-acumuladas", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const t0 = new Date("2026-01-01T03:00:00.000Z"); // 01/01 00:00 em SP
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const asOf = new Date("2026-01-06T03:00:00.000Z"); // 06/01 00:00 em SP
  await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);

  let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 5, "cinco diárias antes da correção");
  assert.equal(statement.total, "50.00");

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });

  statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "20.00", "o total persistido deve acompanhar a entrada corrigida");
});

// A-01 (VOLTA · dinheiro): a correção da data de entrada para MAIS CEDO também reconcilia as diárias.
// Entrada em 04/01 (SP), 2 diárias de R$ 10,00 acumuladas até 06/01; correção da entrada para 01/01 → o
// extrato passa a dever 5 diárias (R$ 50,00), não 2 (R$ 20,00).
test("B-LEG-M01-03 (A-01): corrigir a entrada para uma data anterior acrescenta as diárias faltantes", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const t0 = new Date("2026-01-04T03:00:00.000Z"); // 04/01 00:00 em SP
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
  await seedDailyTariff(tenantId, "svc-daily", 10);

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const asOf = new Date("2026-01-06T03:00:00.000Z"); // 06/01 00:00 em SP
  await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);

  let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 2, "duas diárias antes da correção");
  assert.equal(statement.total, "20.00");

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" });

  statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 5, "cinco diárias após a correção para data anterior");
  assert.equal(statement.total, "50.00", "o total persistido deve acompanhar a entrada corrigida para data anterior");
});

// A-01 (VOLTA · dinheiro) — o SWEEP depois da correção da entrada tem de cobrir o horizonte NOVO. O period_seq
// histórico (inclusive o das DAILY zeradas por estorno) NÃO é cobertura do período devido: a cobertura é o líquido
// positivo por ref_date do horizonte vigente.
const entryCorrectionSweepCases = [
  {
    label: "01/01 → 04/01",
    correctedEntry: "2026-01-04",
    intermediateTotal: "20.00",
    sweepAsOf: "2026-01-10T03:00:00.000Z",
    expectedAccrued: 4,
    finalTotal: "60.00",
    activeRefDates: ["2026-01-04", "2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"],
  },
  {
    label: "01/01 → 10/01",
    correctedEntry: "2026-01-10",
    intermediateTotal: "0.00",
    sweepAsOf: "2026-01-20T03:00:00.000Z",
    expectedAccrued: 10,
    finalTotal: "100.00",
    activeRefDates: ["2026-01-10", "2026-01-11", "2026-01-12", "2026-01-13", "2026-01-14", "2026-01-15", "2026-01-16", "2026-01-17", "2026-01-18", "2026-01-19"],
  },
];

for (const scenario of entryCorrectionSweepCases) {
  test(`B-LEG-M01-03 (A-01): sweep após corrigir a entrada (${scenario.label}) cobre o horizonte novo sem cobrar em dobro`, async () => {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    const tenantId = randomUUID();
    const profileId = randomUUID();
    const impoundRepo = getMemoryImpoundRepositoryForTests();
    const chargeRepo = getMemoryChargeRepositoryForTests();
    chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

    const t0 = new Date("2026-01-01T03:00:00.000Z"); // 01/01 00:00 em SP
    const process = await impoundRepo.openFromRemovalAtomic({
      tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
    });
    await impoundRepo.applyTransition({
      tenantId,
      processId: process.id,
      expectedFrom: "IN_REMOVAL",
      to: "RECEPTION",
      setEnteredAt: true,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
    });
    chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
    await seedDailyTariff(tenantId, "svc-daily", 10);

    const chargeService = createChargeServiceWithResolver(fixedResolver(10));
    const firstAsOf = new Date("2026-01-06T03:00:00.000Z"); // 06/01 00:00 em SP
    await chargeService.accrueProcess(tenantId, process.id, firstAsOf, undefined);
    let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, firstAsOf);
    assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 5, "cinco diárias antes da correção");
    assert.equal(statement.total, "50.00");

    const impoundService = createMemoryImpoundService();
    const requesterId = randomUUID();
    const approverId = randomUUID();
    const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
    const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
    await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
    await impoundService.update(requester, process.id, { entered_at: scenario.correctedEntry, entry_date_reason: "Correção documental" });

    statement = await chargeService.getStatement(chargeActor(tenantId), process.id, firstAsOf);
    assert.equal(statement.total, scenario.intermediateTotal, "total logo após a correção da entrada");

    const sweepAsOf = new Date(scenario.sweepAsOf);
    const sweep = await chargeService.accrueProcess(tenantId, process.id, sweepAsOf, undefined);
    statement = await chargeService.getStatement(chargeActor(tenantId), process.id, sweepAsOf);
    assert.equal(statement.total, scenario.finalTotal, "total devido do horizonte corrigido");
    assert.equal(sweep.errors, 0, "o sweep não pode falhar fechado com tarifa publicada");
    assert.equal(sweep.accrued, scenario.expectedAccrued, "o sweep cria exatamente as coberturas faltantes do horizonte novo");

    const lines = await chargeRepo.listCharges({ tenantId, processId: process.id });
    const activeRefDates = lines
      .filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) > 0)
      .map((line) => line.refDate)
      .sort();
    assert.deepEqual(activeRefDates, scenario.activeRefDates, "multiconjunto de refDates ativas (uma cobrança por período devido)");
    for (const line of lines) {
      if (line.kind !== "DAILY" || line.refDate === undefined || line.refDate >= scenario.correctedEntry) continue;
      assert.equal(dailyNetCents(line.id, lines), 0, `diária anterior à entrada corrigida fica zerada (${line.refDate})`);
    }

    const replay = await chargeService.accrueProcess(tenantId, process.id, sweepAsOf, undefined);
    assert.equal(replay.accrued, 0, "replay do mesmo instante não cria diária");
    statement = await chargeService.getStatement(chargeActor(tenantId), process.id, sweepAsOf);
    assert.equal(statement.total, scenario.finalTotal, "replay conserva o total");
    const afterReplay = await chargeRepo.listCharges({ tenantId, processId: process.id });
    assert.deepEqual(
      afterReplay.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, afterReplay) > 0).map((line) => line.refDate).sort(),
      scenario.activeRefDates,
      "replay conserva o multiconjunto de refDates ativas",
    );
  });
}

// R3 misto — as linhas exatas não consomem o fallback. As órfãs cobrem os primeiros períodos que continuam
// descobertos, mesmo quando esses períodos não formam o prefixo ordinal absoluto do horizonte.
for (const scenario of [
  { label: "E=2/O=2 cobre todo U", orphanCount: 2, expectedAccrued: 0, expectedTotal: "40.00" },
  { label: "E=2/O=1 deixa uma lacuna", orphanCount: 1, expectedAccrued: 1, expectedTotal: "40.00" },
]) {
  test(`B-LEG-M01-03 (R3 misto): ${scenario.label}`, async () => {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    const tenantId = randomUUID();
    const profileId = randomUUID();
    const impoundRepo = getMemoryImpoundRepositoryForTests();
    const chargeRepo = getMemoryChargeRepositoryForTests();
    chargeRepo.setProfileForTests(tenantId, profileId, {
      scope: "YARD",
      model: "ROLLING_24H",
      cap: "UNLIMITED",
      dailyServiceCatalogId: "svc-daily",
    });

    const enteredAt = new Date("2026-01-01T03:00:00.000Z");
    const asOf = new Date("2026-01-05T03:00:00.000Z");
    const process = await impoundRepo.openFromRemovalAtomic({
      tenantId,
      serviceOrderId: randomUUID(),
      profileId,
      originAuthority: "Autoridade de teste",
      unidentifiedReason: "Aguardando vistoria",
      completedAt: enteredAt,
      actorId: undefined,
    });
    await impoundRepo.applyTransition({
      tenantId,
      processId: process.id,
      expectedFrom: "IN_REMOVAL",
      to: "RECEPTION",
      setEnteredAt: true,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
    });
    chargeRepo.setTimezoneForTests(tenantId, process.id, SP);

    const historicalRefDates = ["2026-01-01", "2026-01-03", ...Array.from({ length: scenario.orphanCount }, (_, index) => `2024-02-${String(index + 1).padStart(2, "0")}`)];
    for (const [index, refDate] of historicalRefDates.entries()) {
      const seeded = await chargeRepo.accrueDailyCharge({
        tenantId,
        processId: process.id,
        periodSeq: index + 1,
        refDate,
        unitAmount: "10.00",
        currency: "BRL",
        occurredAt: asOf,
      });
      assert.equal(seeded.created, true, `semeadura histórica ${index + 1}`);
    }
    if (scenario.orphanCount === 1) {
      const zeroedOrphan = await chargeRepo.accrueDailyCharge({
        tenantId,
        processId: process.id,
        periodSeq: historicalRefDates.length + 1,
        refDate: "2024-03-01",
        unitAmount: "10.00",
        currency: "BRL",
        occurredAt: asOf,
      });
      assert.equal(zeroedOrphan.created, true, "semeadura da órfã que será zerada");
      await chargeRepo.createManualCharge({
        tenantId,
        processId: process.id,
        kind: "ADJUSTMENT",
        description: "Zera órfã fora do horizonte",
        quantity: "1.00",
        unitAmount: "10.00",
        totalAmount: "-10.00",
        currency: "BRL",
        adjustmentOfChargeId: zeroedOrphan.charge?.id,
        occurredAt: asOf,
      });
    }

    if (scenario.orphanCount === 2) {
      const coveredByFallback = await chargeRepo.accrueDailyCharge({
        tenantId,
        processId: process.id,
        duePeriodSeq: 2,
        refDateOccurrence: 1,
        refDate: "2026-01-02",
        unitAmount: "10.00",
        currency: "BRL",
        occurredAt: asOf,
      });
      assert.equal(coveredByFallback.created, false, "o repositório aplica O à primeira lacuna de U sob rechecagem");
    }

    const chargeService = createChargeServiceWithResolver(fixedResolver(10));
    const sweep = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
    assert.equal(sweep.accrued, scenario.expectedAccrued, "somente U.slice(O) gera cobrança");
    const statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
    assert.equal(statement.total, scenario.expectedTotal, "o horizonte fica coberto sem duplicação nem subcobrança");

    const replay = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
    assert.equal(replay.accrued, 0, "replay do cenário misto permanece idempotente");
  });
}

test("B-LEG-M01-03 (R3 HEAD): correção para entrada anterior aplica órfãs sobre o horizonte completo antes do prefixo", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const enteredAt = new Date("2026-01-04T03:00:00.000Z");
  const asOf = new Date("2026-01-08T03:00:00.000Z");
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade de teste",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: enteredAt,
    actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
  await seedDailyTariff(tenantId, "svc-daily", 10);

  for (const [index, refDate] of ["2026-01-04", "2026-01-05", "2026-01-06", "2030-01-01"].entries()) {
    const seeded = await chargeRepo.accrueDailyCharge({
      tenantId,
      processId: process.id,
      periodSeq: index + 1,
      refDate,
      unitAmount: "10.00",
      currency: "BRL",
      occurredAt: asOf,
    });
    assert.equal(seeded.created, true, `semeadura histórica ${index + 1}`);
  }

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approver: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] };
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" });

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "60.00", "E=3 e O=1 deixam exatamente duas lacunas no prefixo anterior");
  const lines = await chargeRepo.listCharges({ tenantId, processId: process.id });
  assert.deepEqual(
    lines.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) > 0).map((line) => line.refDate).sort(),
    ["2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06", "2030-01-01"],
    "o fallback cobre 01/01 e as duas lacunas restantes são materializadas",
  );
});

// R3 (decisão do dono) — DAILY ativa importada do legado pode carregar ref_date fora do horizonte
// recomputado. Ela cobre o ordinal ainda devido; o sweep não pode cobrar os mesmos cinco ordinais outra vez.
test("B-LEG-M01-03 (R3): DAILY ativa fora do horizonte cobre o ordinal sem cobrança em dobro", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, {
    scope: "YARD",
    model: "ROLLING_24H",
    cap: "UNLIMITED",
    dailyServiceCatalogId: "svc-daily",
  });

  const enteredAt = new Date("2026-01-01T03:00:00.000Z");
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade de teste",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: enteredAt,
    actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: {
      type: "STATUS_CHANGE",
      payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null },
      occurredAt: enteredAt,
      actorId: undefined,
    },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);

  const asOf = new Date("2026-01-06T03:00:00.000Z");
  for (let periodSeq = 1; periodSeq <= 5; periodSeq += 1) {
    const result = await chargeRepo.accrueDailyCharge({
      tenantId,
      processId: process.id,
      periodSeq,
      refDate: `2024-01-${String(periodSeq).padStart(2, "0")}`,
      unitAmount: "10.00",
      currency: "BRL",
      occurredAt: asOf,
    });
    assert.equal(result.created, true, `semeadura histórica do ordinal ${periodSeq}`);
  }

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "50.00", "ledger legado começa com cinco diárias ativas");

  const sweep = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
  statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(sweep.accrued, 0, "as cinco linhas órfãs cobrem os cinco ordinais devidos");
  assert.equal(statement.total, "50.00", "o sweep não duplica a cobrança do ledger legado");
  assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 5, "nenhuma DAILY duplicada");

  const replay = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
  assert.equal(replay.accrued, 0, "replay permanece idempotente");
});

// A-01 — ida e volta: 01/01 → 06/01 (tudo estornado) → 01/01 de novo. As datas voltam a ser devidas e a DAILY
// zerada NÃO pode cobri-las: o horizonte reaberto ganha linhas novas monotônicas, uma cobrança por período.
test("B-LEG-M01-03 (A-01): entrada corrigida para depois e de volta para a data original cobra cada período uma vez", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const t0 = new Date("2026-01-01T03:00:00.000Z");
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
  await seedDailyTariff(tenantId, "svc-daily", 10);

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const asOf = new Date("2026-01-06T03:00:00.000Z");
  await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-06", entry_date_reason: "Correção documental" });
  let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "0.00", "com a entrada em 06/01 nada é devido em 06/01");

  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Segunda conferência documental" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-01", entry_date_reason: "Retificação da correção" });

  const sweep = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
  assert.equal(sweep.errors, 0);
  statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "50.00", "as cinco datas voltam a ser devidas exatamente uma vez");
  const lines = await chargeRepo.listCharges({ tenantId, processId: process.id });
  assert.deepEqual(
    lines.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) > 0).map((line) => line.refDate).sort(),
    ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"],
    "uma DAILY ativa por período do horizonte reaberto",
  );
  assert.equal(lines.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) === 0).length, 5, "as cinco DAILY estornadas permanecem auditáveis com líquido zero");
  const replay = await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
  assert.equal(replay.accrued, 0, "replay não cria diária");
});

// ── SEG-7-515-01 (VOLTA · dinheiro) — a correção da entrada para MAIS CEDO resolve a tarifa como o motor normal:
// filial e categoria do processo e a vigência da ENTRADA corrigida (decisão do dono M12: vigência para frente; uma
// vigência nova não reprecifica o veículo que já está no pátio). Nunca a data de cada diária, nunca a entrada antiga.
// Catálogo sintético com preços distintos: específica (filial + TRUCK) 43 até 02/01 e 83 depois; genérica 10 e 20.
const RETRO_BRANCH = "40000000-0000-4000-8000-0000000005a1";
const RETRO_ENTERED_AT = new Date("2026-01-01T03:00:00.000Z"); // 01/01 00:00 em SP (entrada corrigida)
const RETRO_PREVIOUS_ENTERED_AT = new Date("2026-01-04T03:00:00.000Z"); // 04/01 00:00 em SP (entrada antiga)
const RETRO_LATE_FROM = new Date("2026-01-02T03:00:00.000Z"); // início da vigência nova (02/01 00:00 em SP)

type RetroCapture = { readonly branchId: string | null; readonly vehicleCategory: string | null; readonly date: string };
type RetroMeasure = {
  readonly result: number;
  readonly captured: readonly RetroCapture[];
  readonly amounts: readonly string[];
  readonly tariffIds: readonly (string | undefined)[];
  readonly refDates: readonly (string | undefined)[];
};

async function measureRetroTariff(mode: "normal" | "retroactive"): Promise<RetroMeasure> {
  const captured: RetroCapture[] = [];
  const writes: Array<{ unitAmount: string; tariffId?: string; refDate?: string }> = [];
  const repository = {
    loadAccrualContext: async () => ({
      tenantId: "synthetic-tenant",
      processId: "synthetic-process",
      enteredAt: RETRO_ENTERED_AT,
      timezone: SP,
      scope: "PUBLIC_AGREEMENT",
      model: "ROLLING_24H",
      cap: "UNLIMITED",
      dailyServiceCatalogId: "synthetic-service",
      branchId: RETRO_BRANCH,
      vehicleCategory: "TRUCK",
      suspensions: [],
    }),
    listCharges: async () => [],
    maxDailyPeriodSeq: async () => 0,
    accrueDailyCharge: async (input: { unitAmount: string; tariffId?: string; refDate?: string }) => {
      writes.push(input);
      return { created: true };
    },
  };
  // Algoritmo REAL de resolução (resolveTariff); só o catálogo é double determinístico de fronteira.
  const catalog = {
    findApplicable: async (_tenantId: string, _serviceId: string, _customerId: string | undefined, ids: ReadonlySet<string>) => {
      const id = [...ids][0];
      return id ? ({ id, unitPrice: Number(id.split(":")[1]), currency: "BRL" } as unknown as Tariff) : undefined;
    },
  };
  const scoped = async (query: { branchId: string | null; vehicleCategory: string | null; date: Date }) => {
    const specific = query.branchId === RETRO_BRANCH && query.vehicleCategory === "TRUCK";
    const generic = query.branchId === null && query.vehicleCategory === null;
    if (!specific && !generic) return new Set<string>();
    const late = query.date.getTime() >= RETRO_LATE_FROM.getTime();
    return new Set([`tariff:${specific ? (late ? 83 : 43) : (late ? 20 : 10)}`]);
  };
  const resolver: TariffResolver = async (input) => {
    captured.push({ branchId: input.branchId ?? null, vehicleCategory: input.vehicleCategory ?? null, date: input.date.toISOString() });
    return resolveTariff(catalog as never, scoped as never, input);
  };
  const service = new ChargeService(repository as never, resolver);
  const result = mode === "normal"
    ? (await service.accrueProcess("synthetic-tenant", "synthetic-process", RETRO_PREVIOUS_ENTERED_AT)).accrued
    : await service.reconcileDailyAccrual("synthetic-tenant", "synthetic-process", undefined, RETRO_PREVIOUS_ENTERED_AT, RETRO_PREVIOUS_ENTERED_AT);
  return {
    result,
    captured,
    amounts: writes.map((write) => write.unitAmount),
    tariffIds: writes.map((write) => write.tariffId),
    refDates: writes.map((write) => write.refDate),
  };
}

test("B-LEG-M01-03 (SEG-7-515-01): controle — o caminho normal resolve filial, categoria e vigência da entrada", async () => {
  const measured = await measureRetroTariff("normal");
  assert.equal(measured.result, 3);
  assert.deepEqual(measured.captured, Array.from({ length: 3 }, () => ({ branchId: RETRO_BRANCH, vehicleCategory: "TRUCK", date: RETRO_ENTERED_AT.toISOString() })));
  assert.deepEqual(measured.amounts, ["43.00", "43.00", "43.00"]);
});

test("B-LEG-M01-03 (SEG-7-515-01): retroativo preserva filial", async () => {
  const measured = await measureRetroTariff("retroactive");
  assert.equal(measured.result, 3, "três diárias anteriores à entrada antiga");
  assert.deepEqual(measured.captured.map((call) => call.branchId), [RETRO_BRANCH, RETRO_BRANCH, RETRO_BRANCH], "a filial do processo em toda resolução");
});

test("B-LEG-M01-03 (SEG-7-515-01): retroativo preserva categoria", async () => {
  const measured = await measureRetroTariff("retroactive");
  assert.equal(measured.result, 3, "três diárias anteriores à entrada antiga");
  assert.deepEqual(measured.captured.map((call) => call.vehicleCategory), ["TRUCK", "TRUCK", "TRUCK"], "a categoria do veículo em toda resolução");
});

test("B-LEG-M01-03 (SEG-7-515-01): retroativo preserva vigencia", async () => {
  const measured = await measureRetroTariff("retroactive");
  assert.equal(measured.result, 3, "três diárias anteriores à entrada antiga");
  const entry = RETRO_ENTERED_AT.toISOString();
  assert.deepEqual(measured.captured.map((call) => call.date), [entry, entry, entry], "vigência da entrada corrigida (01/01), nunca a data de cada diária nem a entrada antiga (04/01)");
  assert.deepEqual(measured.refDates, ["2026-01-01", "2026-01-02", "2026-01-03"], "a identidade por período (refDate) não muda");
});

// Integração pelo caminho do produto: ImpoundService.update → reconciliação → resolvedor de memória REAL (tabelas
// publicadas por filial/categoria/vigência). Soma em string, tarifa, refDates, controle normal igual e replay.
async function seedRetroTariffTable(input: {
  tenantId: string;
  name: string;
  unitPrice: number;
  branchId?: string;
  vehicleCategory?: string;
  validFrom?: Date;
  validTo?: Date;
}): Promise<string> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId: input.tenantId,
    name: input.name,
    currency: "BRL",
    version: 1,
    status: "published",
    branchId: input.branchId,
    vehicleCategory: input.vehicleCategory,
    validFrom: input.validFrom,
    validTo: input.validTo,
  });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId: input.tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId: "svc-daily",
    name: "Diária",
    billingMode: "DAILY", unitPrice: input.unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
  return tariff.id;
}

async function openRetroProcess(tenantId: string, profileId: string, yardId: string, enteredAt: Date): Promise<string> {
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const process = await impoundRepo.createProcess({
    tenantId,
    vehicleUnidentified: true,
    unidentifiedReason: "Aguardando vistoria",
    vehicleCategory: "TRUCK",
    yardId,
    profileId,
    originAuthority: "Autoridade de teste",
    openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setTimezoneForTests(tenantId, process.id, SP);
  return process.id;
}

test("B-LEG-M01-03 (SEG-7-515-01): retroativo cobra tarifa especifica de entrada", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const branchId = randomUUID();
  const yardId = randomUUID();
  getMemoryBranchRepositoryForTests().registerYardForTests(tenantId, yardId, branchId);
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const earlyUntil = new Date(RETRO_LATE_FROM.getTime() - 1);
  const specificEarly = await seedRetroTariffTable({ tenantId, name: "Específica entrada", unitPrice: 43, branchId, vehicleCategory: "TRUCK", validTo: earlyUntil });
  const specificLate = await seedRetroTariffTable({ tenantId, name: "Específica nova vigência", unitPrice: 83, branchId, vehicleCategory: "TRUCK", validFrom: RETRO_LATE_FROM });
  await seedRetroTariffTable({ tenantId, name: "Genérica entrada", unitPrice: 10, validTo: earlyUntil });
  await seedRetroTariffTable({ tenantId, name: "Genérica nova vigência", unitPrice: 20, validFrom: RETRO_LATE_FROM });

  const chargeService = createChargeServiceWithResolver(createMemoryResolveTariff());

  // Controle: processo que entrou em 01/01 pelo caminho normal cobra a específica da entrada nas três diárias.
  const controlId = await openRetroProcess(tenantId, profileId, yardId, RETRO_ENTERED_AT);
  const control = await chargeService.accrueProcess(tenantId, controlId, RETRO_PREVIOUS_ENTERED_AT, undefined);
  assert.equal(control.errors, 0);
  assert.equal(control.accrued, 3);
  const controlLines = await chargeRepo.listCharges({ tenantId, processId: controlId });
  assert.deepEqual(controlLines.filter((line) => line.kind === "DAILY").map((line) => line.tariffId), [specificEarly, specificEarly, specificEarly], "controle: tarifa específica da entrada");

  // Processo que entrou em 04/01 (tarifa específica da vigência nova) e teve a entrada corrigida para 01/01.
  const processId = await openRetroProcess(tenantId, profileId, yardId, RETRO_PREVIOUS_ENTERED_AT);
  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, processId, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" });

  const lines = await chargeRepo.listCharges({ tenantId, processId });
  const dailies = lines.filter((line) => line.kind === "DAILY").sort((a, b) => String(a.refDate).localeCompare(String(b.refDate)));
  assert.deepEqual(dailies.map((line) => line.refDate), ["2026-01-01", "2026-01-02", "2026-01-03"], "três diárias anteriores à entrada antiga");
  assert.deepEqual(dailies.map((line) => line.unitAmount), ["43.00", "43.00", "43.00"], "preço da tarifa específica vigente na entrada corrigida");
  assert.deepEqual(dailies.map((line) => line.tariffId), [specificEarly, specificEarly, specificEarly], "tarifa específica da entrada, nunca a genérica nem a da vigência nova");
  assert.ok(!dailies.some((line) => line.tariffId === specificLate), "a vigência nova não reprecifica");
  let statement = await chargeService.getStatement(chargeActor(tenantId), processId, RETRO_PREVIOUS_ENTERED_AT);
  assert.equal(statement.total, "129.00", "3 × 43,00 — igual ao controle normal");
  const controlStatement = await chargeService.getStatement(chargeActor(tenantId), controlId, RETRO_PREVIOUS_ENTERED_AT);
  assert.equal(controlStatement.total, statement.total, "retroativo e caminho normal cobram o mesmo");

  const replay = await chargeService.reconcileDailyAccrual(tenantId, processId, undefined, RETRO_PREVIOUS_ENTERED_AT, RETRO_PREVIOUS_ENTERED_AT);
  assert.equal(replay, 0, "replay não cria diária");
  statement = await chargeService.getStatement(chargeActor(tenantId), processId, RETRO_PREVIOUS_ENTERED_AT);
  assert.equal(statement.total, "129.00", "replay conserva o total");
  assert.equal((await chargeRepo.listCharges({ tenantId, processId })).length, lines.length, "replay não acrescenta linhas");
});

// ── AT-01 (VOLTA conf-pr676-seg-7-559 · dinheiro) — a correção da data de entrada é UMA unidade de trabalho:
// processo, evento de correção, estornos/diárias, eventos financeiros, head/hash da cadeia e âncoras mudam juntos
// ou nada muda. Cada falha é injetada no ponto REAL da unidade e propagada (AT5: exceção nunca vira sucesso).
const ATOMIC_MARKER = "injected-entry-correction-failure";

type AtomicCase = {
  readonly tariff: Tariff;
  readonly tenantId: string;
  readonly processId: string;
  readonly impoundRepo: ReturnType<typeof getMemoryImpoundRepositoryForTests>;
  readonly chargeRepo: ReturnType<typeof getMemoryChargeRepositoryForTests>;
  readonly chargeService: ChargeService;
  readonly impoundService: ReturnType<typeof createMemoryImpoundService>;
  readonly requester: ImpoundActorContext;
  readonly asOf: Date;
};

async function setupAtomicCase(entryIso: string, capDates?: ReturnType<typeof entryCapDates>): Promise<AtomicCase> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: capDates ? "SIX_MONTHS" : "UNLIMITED", dailyServiceCatalogId: "svc-daily" });
  const t0 = new Date(entryIso);
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
  });
  await impoundRepo.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);
  const tariff = await seedDailyTariff(tenantId, "svc-daily", 10);
  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const asOf = capDates?.cutoff ?? new Date("2026-01-06T03:00:00.000Z");
  if (!capDates) await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);
  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  return { tenantId, tariff, processId: process.id, impoundRepo, chargeRepo, chargeService, impoundService, requester, asOf };
}

for (const scenario of entryCapCases) {
  test(`T-CAP-LEG: ${scenario.name}`, async (t) => {
    const dates = entryCapDates(scenario);
    t.mock.timers.enable({ apis: ["Date"], now: shiftDay(dates.cutoff, 1) });
    const c = await setupAtomicCase(dates.entry.toISOString(), dates);
    const { tenantId, processId, chargeRepo, chargeService, impoundService, requester, asOf } = c;
    if (scenario.legacy) {
      chargeRepo.setLegacyConferenceForTests(tenantId, processId, {
        legacyMapped: true,
        latest: { status: "confirmed", checkedAt: asOf, legacyBilledThrough: dates.through, otherCharges: "none" },
        paidOn: scenario.paid ? dates.through.toISOString().slice(0, 10) : null,
      });
    }
    const book = await checkEntryCap(scenario, dates, {
      tenantId, processId, chargeRepo, chargeService, actorId: requester.userId,
      accrue: () => chargeService.accrueProcess(tenantId, processId, asOf),
      lowerTariff: () => getMemoryTariffRepositoryForTests().update({ tenantId, tariffId: c.tariff.id, unitPrice: 5 }),
      correct: async (date) => (await impoundService.update(requester, processId, {
        entered_at: date.toISOString(), entry_date_reason: "Correção documental",
      })).enteredAt,
      verify: async () => (await impoundService.verify(requester, processId)).valid,
      total: async () => (await chargeService.getStatement(chargeActor(tenantId), processId, asOf)).total,
    });
    if (process.env.ENTRY_CAP_BOOKS) console.log("CAP_BOOK", scenario.name, JSON.stringify(book));
  });
}

// Retrato COMPLETO do que a correção pode tocar: o processo inteiro (data, head/hash, carimbos), a cadeia de eventos
// (id/seq/hash/tipo), as âncoras e o ledger (id/tipo/valor/alvo). Comparar só o total não basta.
async function snapshotEntryState(c: AtomicCase): Promise<unknown> {
  const process = await c.impoundRepo.findProcessById(c.tenantId, c.processId);
  const events = await c.impoundRepo.listEvents(c.tenantId, c.processId);
  const anchors = await c.impoundRepo.listAuditAnchors(c.tenantId, c.processId);
  const charges = await c.chargeRepo.listCharges({ tenantId: c.tenantId, processId: c.processId });
  return {
    process,
    events: events.map((event) => [event.id, event.seq, event.type, event.hash]),
    anchors: anchors.map((anchor) => [anchor.seq, anchor.hash]),
    charges: charges.map((charge) => [charge.id, charge.kind, charge.totalAmount, charge.refDate ?? null, charge.adjustmentOfChargeId ?? null]),
  };
}

async function withPatched<T extends object, K extends keyof T>(target: T, key: K, replacement: T[K], run: () => Promise<void>): Promise<void> {
  const original = target[key];
  target[key] = replacement;
  try {
    await run();
  } finally {
    target[key] = original;
  }
}

test("B-LEG-M01-03 (AT1): falha financeira preserva entrada e cadeia anteriores", async () => {
  const c = await setupAtomicCase("2026-01-01T03:00:00.000Z");
  const before = await snapshotEntryState(c);
  let calls = 0;
  await withPatched(ChargeService.prototype, "reconcileDailyAccrual", async function () {
    calls += 1;
    throw new Error(ATOMIC_MARKER);
  }, async () => {
    await assert.rejects(c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }), new RegExp(ATOMIC_MARKER));
  });
  assert.equal(calls, 1, "a injeção foi alcançada pela correção");
  assert.deepEqual(await snapshotEntryState(c), before, "nada da correção sobrevive à falha financeira");
  const statement = await c.chargeService.getStatement(chargeActor(c.tenantId), c.processId, c.asOf);
  assert.equal(statement.total, "50.00");
});

test("B-LEG-M01-03 (AT2): falha depois do estorno não publica nenhuma parte", async () => {
  const c = await setupAtomicCase("2026-01-01T03:00:00.000Z");
  const before = await snapshotEntryState(c);
  const proto = Object.getPrototypeOf(c.chargeRepo) as InMemoryChargeRepository;
  const original = proto.reverseDailyCharges;
  let reversedBeforeFailure = 0;
  await withPatched(proto, "reverseDailyCharges", async function (this: InMemoryChargeRepository, input) {
    reversedBeforeFailure = await original.call(this, input);
    throw new Error(ATOMIC_MARKER);
  }, async () => {
    await assert.rejects(c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }), new RegExp(ATOMIC_MARKER));
  });
  assert.equal(reversedBeforeFailure, 3, "o estorno real escreveu antes da falha");
  assert.deepEqual(await snapshotEntryState(c), before, "estornos, eventos e entrada voltam ao estado anterior");
});

test("B-LEG-M01-03 (AT3): falha na segunda diária retroativa reverte a primeira", async () => {
  const c = await setupAtomicCase("2026-01-04T03:00:00.000Z");
  const before = await snapshotEntryState(c);
  const proto = Object.getPrototypeOf(c.chargeRepo) as InMemoryChargeRepository;
  const original = proto.accrueDailyCharge;
  let accrualCalls = 0;
  await withPatched(proto, "accrueDailyCharge", async function (this: InMemoryChargeRepository, input) {
    accrualCalls += 1;
    if (accrualCalls === 2) throw new Error(ATOMIC_MARKER);
    return original.call(this, input);
  }, async () => {
    await assert.rejects(c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-01", entry_date_reason: "Correção documental" }), new RegExp(ATOMIC_MARKER));
  });
  assert.equal(accrualCalls, 2, "a primeira diária retroativa executou; a segunda falhou");
  assert.deepEqual(await snapshotEntryState(c), before, "a primeira diária retroativa não sobrevive à falha da segunda");
  const statement = await c.chargeService.getStatement(chargeActor(c.tenantId), c.processId, c.asOf);
  assert.equal(statement.total, "20.00");
});

test("B-LEG-M01-03 (AT4): retry depois da falha aplica a correção completa uma vez", async () => {
  const c = await setupAtomicCase("2026-01-01T03:00:00.000Z");
  await withPatched(ChargeService.prototype, "reconcileDailyAccrual", async function () {
    throw new Error(ATOMIC_MARKER);
  }, async () => {
    await assert.rejects(c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" }), new RegExp(ATOMIC_MARKER));
  });
  const returned = await c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });
  assert.equal(returned.enteredAt?.toISOString(), "2026-01-04T03:00:00.000Z");
  const stored = await c.impoundRepo.findProcessById(c.tenantId, c.processId);
  assert.equal(returned.custodySeqHead, stored?.custodySeqHead, "o processo devolvido traz o head depois dos eventos financeiros");
  assert.equal(returned.custodyHashHead, stored?.custodyHashHead);
  let statement = await c.chargeService.getStatement(chargeActor(c.tenantId), c.processId, c.asOf);
  assert.equal(statement.total, "20.00", "o retry aplica a reconciliação completa");
  const lines = await c.chargeRepo.listCharges({ tenantId: c.tenantId, processId: c.processId });
  assert.equal(lines.filter((line) => line.kind === "ADJUSTMENT").length, 3, "três compensações, uma por diária sobre-acumulada");
  const afterRetry = await snapshotEntryState(c);
  await c.impoundService.update(c.requester, c.processId, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });
  assert.deepEqual(await snapshotEntryState(c), afterRetry, "repetir a mesma correção não cria linha nem evento");
  statement = await c.chargeService.getStatement(chargeActor(c.tenantId), c.processId, c.asOf);
  assert.equal(statement.total, "20.00");
});
