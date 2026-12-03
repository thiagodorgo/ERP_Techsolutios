import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { dailyNetCents } from "../src/modules/charging/charge.repository.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";

const SP = "America/Sao_Paulo";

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
async function seedDailyTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${serviceCatalogId}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: priceTable.id, serviceCatalogId, name: "Diária", unitPrice, currency: "BRL", origin: "test", status: "active" });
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
