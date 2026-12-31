import { recipientForStart } from "./helpers/release-recipient-start.js";
import assert from "node:assert/strict";
import { seedAuctionOwnerAr } from "./helpers/auction-eligible-memory.js";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { env } from "../src/config/env.js";
import { localDateStr, computeDuePeriods, summarizeAccrual, type AccrualParams } from "../src/modules/charging/charge.accrual.js";
import {
  computeReleaseChargeState,
  createChargeServiceWithResolver,
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { toChargeStatementDto } from "../src/modules/charging/charge.dto.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { toOwnerDossierDto, toOwnerPortalProcessDto } from "../src/modules/owner-portal/owner-portal.dto.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { decideLegacyBilledPeriod, decideLegacyChargeBasis } from "../src/modules/release/release-legacy-billed-period.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

// B-RECICLAGEM-DIRETA-DESLIGA: a reciclagem direta nasce desligada; aqui ela é ligada para provar o código guardado.
env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
env.AUCTION_DIRECT_RECYCLING_ENABLED = true;

// B-LEG-M03-CONFERENCIA-PERIODO, fatia F1 — o motor de diárias respeita o que o sistema antigo já cobrou.
// Diária de R$ 45,00; horários do pátio em São Paulo (UTC-3).

const TZ = "America/Sao_Paulo";
const UNIT_CENTS = 4_500;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const days = (from: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));

const ENTRY = at("2026-06-10T14:30");
const EXIT = at("2026-06-20T15:00");

function params(model: AccrualParams["model"], through: string | null | undefined, overrides: Partial<AccrualParams> = {}): AccrualParams {
  return {
    t0: ENTRY, asOf: EXIT, timezone: TZ, model, cap: "SIX_MONTHS", suspensions: [],
    ...(through === undefined ? {} : { legacyBilledThrough: through }),
    ...overrides,
  };
}
const dates = (p: AccrualParams): string[] => computeDuePeriods(p).map((period) => period.refDate);

test("conferencia: motor cobra so depois do ultimo dia do antigo", () => {
  const table: ReadonlyArray<[AccrualParams["model"], string | null, number, number]> = [
    // modelo, último dia do antigo, diárias do ERP, centavos do ERP
    ["ROLLING_24H", null, 10, 45_000],
    ["ROLLING_24H", "2026-06-14", 5, 22_500],
    ["ROLLING_24H", "2026-06-15", 4, 18_000], // erro de digitação: a data do pagamento no lugar do último dia
    ["ROLLING_24H", "2026-06-16", 3, 13_500],
    ["ROLLING_24H", "2026-06-12", 7, 31_500],
    ["DATE_BASED", "2026-06-14", 5, 22_500],
    ["CALENDAR", "2026-06-14", 6, 27_000],
  ];
  for (const [model, through, erpDays, erpCents] of table) {
    const label = `${model} até ${through}`;
    const whole = params(model, undefined);
    const own = params(model, through);
    const summary = summarizeAccrual(own);
    assert.equal(summary.nAccrue, erpDays, label);
    assert.equal(summary.nAccrue * UNIT_CENTS, erpCents, label);
    // Antigo + ERP = o total sem o antigo, sem dia repetido e sem dia de fora.
    assert.equal(summary.legacyCoveredCount + summary.nAccrue, summarizeAccrual(whole).nAccrue, label);
    const legacyDates = through === null ? [] : dates(whole).filter((date) => date <= through);
    assert.deepEqual([...legacyDates, ...dates(own)], dates(whole), label);
    assert.deepEqual(computeDuePeriods(own).map((period) => period.periodSeq), days("2026-01-01", erpDays).map((_, i) => i + 1), label);
  }
  // Pagou no antigo e sai em 15/06 às 14:00: nada a cobrar no ERP.
  const sameDay = params("ROLLING_24H", "2026-06-14", { asOf: at("2026-06-15T14:00") });
  assert.equal(summarizeAccrual(sameDay).nAccrue, 0);
  assert.deepEqual(dates(sameDay), []);
});

test("conferencia: teto e franquia contam desde a entrada", () => {
  const capped = params("ROLLING_24H", "2026-06-28", { t0: at("2026-03-01T10:00"), asOf: at("2026-09-30T10:00") });
  const summary = summarizeAccrual(capped);
  assert.deepEqual(
    { covered: summary.legacyCoveredCount, erp: summary.nAccrue, capReached: summary.capReached, nDue: summary.nDue },
    { covered: 120, erp: 60, capReached: true, nDue: 213 },
  );
  assert.deepEqual([dates(capped)[0], dates(capped).at(-1)], ["2026-06-29", "2026-08-27"], "o 180º dia da entrada é o último");

  for (const model of ["ROLLING_24H", "DATE_BASED"] as const) {
    const free = params(model, "2026-06-14", { dailyFreeAllowance: 2 });
    const freeSummary = summarizeAccrual(free);
    assert.equal(freeSummary.nCharged, 8, model);
    assert.deepEqual([freeSummary.legacyCoveredCount, freeSummary.nAccrue], [3, 5], model);
    // Nenhuma diária do ERP leva a data de um dia que o recibo antigo já traz.
    assert.deepEqual(dates(free), days("2026-06-15", 5), model);
  }
});

test("conferencia: pagamento adiantado", () => {
  const until = (asOf: string) => params("ROLLING_24H", "2026-06-18", { asOf: at(asOf) });
  for (const day of ["13", "14", "15", "16", "17", "18"]) assert.equal(summarizeAccrual(until(`2026-06-${day}T15:00`)).nAccrue, 0, day);
  assert.deepEqual(dates(until("2026-06-19T15:00")), [], "a diária de 18/06, paga adiantado, vence em 19/06 às 14:30");
  assert.deepEqual(dates(until("2026-06-20T15:00")), ["2026-06-19"], "o dia seguinte ao pago volta a ser cobrado");
});

// ── memória ─────────────────────────────────────────────────────────────────────────────────────────────────
type Ctx = { tenantId: string; processId: string; dailyServiceCatalogId: string };

async function setup(t0: Date): Promise<Ctx> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: t0, actorId: undefined,
  });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: t0, actorId: undefined },
    });
  }
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  return { tenantId, processId: process.id, dailyServiceCatalogId };
}

type Check = { status: "confirmed" | "divergent"; through?: string | null; otherCharges?: "none" | "posted" | null };

function conference(ctx: Ctx, check: Check | null, origin: "mapped" | "promoted" = "mapped"): void {
  const latest = check === null ? null : {
    status: check.status,
    checkedAt: new Date(),
    legacyBilledThrough: check.through ? new Date(`${check.through}T00:00:00.000Z`) : null,
    otherCharges: check.otherCharges === undefined ? "none" : check.otherCharges,
  };
  getMemoryChargeRepositoryForTests().setLegacyConferenceForTests(ctx.tenantId, ctx.processId, { legacyMapped: origin === "mapped", promotedFromArchive: origin === "promoted", latest });
  getMemoryReleaseRepositoryForTests().setLegacyBilledPeriodForTests(ctx.tenantId, ctx.processId, {
    legacyMapped: origin === "mapped", promotedFromArchive: origin === "promoted", latest,
  });
}

function engine() {
  const seen = { tariff: 0 };
  const service = createChargeServiceWithResolver(async () => {
    seen.tariff += 1;
    return { id: randomUUID(), unitPrice: 45, currency: "BRL" } as never;
  });
  return { service, seen };
}

const lines = (ctx: Ctx) => getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId: ctx.processId });
const reasonIs = (reason: string) => (error: unknown): boolean => (error as { reason?: string }).reason === reason;

function actor(tenantId: string): ReleaseActorContext {
  const userId = randomUUID();
  // B-SEG-RECORTE-PATIO F04a corte 2: a reciclagem é ação de leilão e aplica o alcance — concessão ORGANIZATION (só preparação).
  void getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  return {
    tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:settle"],
  };
}

test("conferencia: pendente e divergente nao lancam diaria", async () => {
  const ctx = await setup(ENTRY);
  const repo = getMemoryChargeRepositoryForTests();
  for (const check of [null, { status: "divergent" }, { status: "divergent", through: "2026-06-14" }] as const) {
    conference(ctx, check);
    const { service, seen } = engine();
    assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 0, errors: 1 });
    assert.equal(seen.tariff, 0, "nem chega a procurar tarifa");
    // Quem chegar direto ao repositório também é recusado, com a recusa refeita sob a trava.
    await assert.rejects(repo.accrueDailyCharge({
      tenantId: ctx.tenantId, processId: ctx.processId, duePeriodSeq: 1, refDateOccurrence: 1, refDate: "2026-06-10",
      unitAmount: "45.00", currency: "BRL", occurredAt: EXIT,
    } as never), reasonIs("legacy_billed_period_unconfirmed"));
    assert.deepEqual(await lines(ctx), []);
    assert.equal(await service.reconcileDailyAccrual(ctx.tenantId, ctx.processId, undefined, EXIT, at("2026-06-12T10:00")), 0, "corrigir a entrada não falha nem lança");
  }
  conference(ctx, { status: "confirmed", through: "2026-06-14" });
  const { service } = engine();
  assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 5, errors: 0 });
  assert.deepEqual((await lines(ctx)).map((line) => line.refDate), days("2026-06-15", 5));
  assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 0, errors: 0 }, "repetir não lança de novo");
});

test("conferencia: diaria estornada nao conta no fecho", async () => {
  const ctx = await setup(ENTRY);
  const repo = getMemoryChargeRepositoryForTests();
  const { service } = engine();
  conference(ctx, { status: "confirmed", through: "2026-06-14" });
  await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT);
  const state = async () => computeReleaseChargeState((await repo.loadAccrualContext(ctx.tenantId, ctx.processId))!, await lines(ctx), EXIT);

  // Correção de 14/06 para 16/06: 15 e 16/06 voltam a ser do antigo.
  conference(ctx, { status: "confirmed", through: "2026-06-16" });
  const undone = (await lines(ctx)).filter((line) => line.kind === "DAILY" && line.refDate! <= "2026-06-16");
  assert.equal(undone.length, 2);
  await repo.reverseDailyCharges({
    tenantId: ctx.tenantId, processId: ctx.processId, description: "Estorno: diária já cobrada pelo sistema antigo", occurredAt: EXIT,
    estornos: undone.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
  });
  const forward = await state();
  assert.deepEqual(forward.overAccruedDailyIds, [], "nenhuma diária boa é apontada como a mais");
  assert.deepEqual([forward.persistedDailyCount, forward.dailyShortfall, forward.settledTotal, forward.reconciliationConsistent], [3, 0, "135.00", true]);
  assert.deepEqual((await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT)).accrued, 0);

  // E de volta, para 12/06: 13, 14, 15 e 16/06 são do ERP.
  conference(ctx, { status: "confirmed", through: "2026-06-12" });
  assert.equal((await state()).dailyShortfall, 4);
  assert.equal((await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT)).accrued, 4);
  const back = await state();
  assert.deepEqual([back.persistedDailyCount, back.overAccruedDailyIds.length, back.dailyShortfall, back.settledTotal], [7, 0, 0, "315.00"]);
});

test("conferencia: processo comum igual a antes", async () => {
  // Números da main antes deste bloco, escritos à mão: o processo comum não pode mudar.
  const base = { ROLLING_24H: [10, 10], DATE_BASED: [10, 10], CALENDAR: [11, 11] } as const;
  for (const model of ["ROLLING_24H", "DATE_BASED", "CALENDAR"] as const) {
    const [nDue, nAccrue] = base[model];
    assert.deepEqual(summarizeAccrual(params(model, undefined)), {
      nDue, capCount: 180, nCharged: nDue, freeAllowanceCount: 0, nAccrue, legacyCoveredCount: 0, capReached: false,
    });
    assert.deepEqual(dates(params(model, undefined)), days("2026-06-10", nAccrue));
  }
  // A etiqueta com franquia, sem o antigo, segue como era.
  assert.deepEqual(dates(params("ROLLING_24H", undefined, { dailyFreeAllowance: 2 })), days("2026-06-10", 8));

  for (const origin of ["common"] as const) {
    const ctx = await setup(ENTRY);
    const loaded = await getMemoryChargeRepositoryForTests().loadAccrualContext(ctx.tenantId, ctx.processId);
    assert.equal("legacyHold" in loaded!, false, origin);
    assert.equal("legacyBilledThrough" in loaded!, false, origin);
    const { service } = engine();
    assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 10, errors: 0 }, origin);
    assert.deepEqual(await service.closeLegacyDailiesForExit(ctx.tenantId, ctx.processId, EXIT), { hold: false, errors: 0 }, origin);
  }
});

test("conferencia: libera quem pagou tudo no antigo", async () => {
  const ENTRY_AGO = 4 * 86_400_000 + 2 * 3_600_000;
  const localToday = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  const scenario = async (check: Check | "common", ago: number) => {
    const ctx = await setup(new Date(Date.now() - ago));
    if (check !== "common") conference(ctx, check);
    const release = createMemoryReleaseService();
    const who = actor(ctx.tenantId);
    await release.start(who, ctx.processId, { ...recipientForStart, recipient_name: "Quem retira" });
    await release.approve(who, ctx.processId, { authority_reference: "AUT", ...(await attachReleaseDocument(who, ctx.processId)) });
    await release.setRecipient(who, ctx.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    return { ctx, consume: () => release.consume(who, ctx.processId) };
  };

  const paid = await scenario({ status: "confirmed", through: localToday }, ENTRY_AGO);
  assert.equal((await paid.consume()).release.status, "COMPLETED");
  assert.deepEqual(await lines(paid.ctx), [], "sai sem cobrança nova");

  // Zero cobrança só vale para quem pagou TUDO no antigo e não deve mais nada.
  const HOUR = 3_600_000;
  for (const [label, check] of [
    ["o antigo não cobrou nada", { status: "confirmed", through: null }],
    ["há outra cobrança em aberto", { status: "confirmed", through: localToday, otherCharges: "posted" }],
    ["processo comum", "common"],
  ] as const) {
    const refused = await scenario(check as Check | "common", HOUR);
    await assert.rejects(refused.consume(), reasonIs("release_no_charges_posted"), label);
  }
});

test("conferencia: sem resposta continua pendente", async () => {
  const unanswered = { status: "confirmed", checkedAt: new Date(), legacyBilledThrough: new Date("2026-06-14T00:00:00Z"), otherCharges: null };
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest: unanswered }).status, "pending");
  assert.deepEqual(decideLegacyChargeBasis(1, unanswered), { hold: true, through: null, paidStopCandidate: null });
  assert.deepEqual(decideLegacyChargeBasis(1, { ...unanswered, otherCharges: "none" }), { hold: false, through: "2026-06-14", paidStopCandidate: null });
  assert.deepEqual(decideLegacyChargeBasis(1, null), { hold: true, through: null, paidStopCandidate: null });

  const ctx = await setup(ENTRY);
  conference(ctx, { status: "confirmed", through: "2026-06-14", otherCharges: null });
  const { service } = engine();
  assert.equal((await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT)).errors, 1);
  await assert.rejects(createMemoryReleaseService().start(actor(ctx.tenantId), ctx.processId, { ...recipientForStart, recipient_name: "Quem retira" }), reasonIs("legacy_billed_period_unconfirmed"));
  assert.deepEqual(await lines(ctx), []);
});

test("quitacao recusada em conferencia", async () => {
  const ctx = await setup(new Date(Date.now() - 3_600_000));
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: ctx.tenantId, processId: ctx.processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date(),
  });
  const [removal] = await lines(ctx);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId: ctx.tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(ctx.tenantId, ctx.processId, account.id);
  const service = createMemoryChargeService();
  const settle = (extra: Record<string, unknown>) => service.settle(actor(ctx.tenantId) as never, ctx.processId, {
    account_id: account.id, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(), ...extra,
  });
  for (const check of [null, { status: "divergent" }] as const) {
    conference(ctx, check);
    await assert.rejects(settle({}), reasonIs("legacy_billed_period_unconfirmed"), "total");
    await assert.rejects(settle({ charge_ids: [removal!.id] }), reasonIs("legacy_billed_period_unconfirmed"), "parcial");
    await assert.rejects(service.settle(actor(ctx.tenantId) as never, ctx.processId, { amount: "0.00", client_action_id: randomUUID() }), reasonIs("legacy_billed_period_unconfirmed"), "R$ 0,00");
    assert.deepEqual(await lines(ctx), [removal], "nada foi gravado");
    // Pagamento on-line: é este sinal que faz a criação da cobrança responder 422 reconciliation_pending.
    assert.equal((await service.getSettleableDueCents(ctx.tenantId, ctx.processId))?.overAccruedUnreconciled, true);
  }
  conference(ctx, { status: "confirmed", through: null });
  assert.deepEqual(await service.getSettleableDueCents(ctx.tenantId, ctx.processId), { dueCents: 15_000, overAccruedUnreconciled: false, currency: "BRL" });
  assert.equal((await settle({})).kind, "settlement");
});

async function withoutEntry(ctx: Ctx): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  impound.seedProcessForTests({ ...(await impound.findProcessById(ctx.tenantId, ctx.processId))!, enteredAt: undefined });
}

test("conferencia: sem data de entrada tambem fica parado, e nao sai por reciclagem", async () => {
  const ctx = await setup(ENTRY);
  await withoutEntry(ctx);
  const { service } = engine();
  const recycle = () => createMemoryAuctionService().reclassifyUnrecoverable(actor(ctx.tenantId), ctx.processId, { classification: "UNRECOVERABLE", reason: "Inservível" });
  for (const check of [null, { status: "divergent" }] as const) {
    conference(ctx, check);
    assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 0, errors: 1 });
    await assert.rejects(recycle(), reasonIs("auction_daily_charges_unpostable"));
    assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))?.status, "ACTIVE_CUSTODY");
  }
  conference(ctx, null, "promoted");
  assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 0, errors: 1 });
  await assert.rejects(recycle(), reasonIs("auction_daily_charges_unpostable"));
  assert.equal((await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))?.status, "ACTIVE_CUSTODY");
});

test("conferencia: quem decide saida ou total nao recebe estado do livro", async () => {
  const ctx = await setup(ENTRY);
  const { service } = engine();
  // "Nada cobrado" com as 10 diárias no livro: contagem idêntica antes e depois de virar divergente.
  conference(ctx, { status: "confirmed", through: null });
  await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT);
  assert.equal((await service.getReleaseChargeState(ctx.tenantId, ctx.processId, EXIT))?.nAccrueAtFreeze, 10);
  assert.equal((await service.getCascadeExpenseClaim(ctx.tenantId, ctx.processId, EXIT))?.claimCents, 45_000);
  for (const entered of [true, false]) {
    if (!entered) await withoutEntry(ctx);
    for (const check of [{ status: "divergent" }, { status: "confirmed", through: null, otherCharges: null }] as const) {
      conference(ctx, check);
      assert.equal(await service.getReleaseChargeState(ctx.tenantId, ctx.processId, EXIT), undefined);
      assert.equal(await service.getCascadeExpenseClaim(ctx.tenantId, ctx.processId, EXIT), undefined);
      assert.equal((await service.getSettleableDueCents(ctx.tenantId, ctx.processId, EXIT))?.overAccruedUnreconciled, true);
    }
    conference(ctx, null, "promoted");
    assert.equal(await service.getReleaseChargeState(ctx.tenantId, ctx.processId, EXIT), undefined);
    assert.equal(await service.getCascadeExpenseClaim(ctx.tenantId, ctx.processId, EXIT), undefined);
  }
});

test("conferencia: venda recusada quando a conferencia vira divergente antes de gravar", async () => {
  const ctx = await setup(ENTRY);
  resetAuctionRuntimeForTests();
  conference(ctx, { status: "confirmed", through: null });
  const auction = getMemoryAuctionRepositoryForTests();
  const auctionProcess = (await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))!;
  auction.setAuctionProfileForTests(ctx.tenantId, auctionProcess.profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  await seedAuctionOwnerAr(ctx.tenantId, ctx.processId, auctionProcess.enteredAt!);
  const base = { tenantId: ctx.tenantId, processId: ctx.processId, actorId: undefined, roundNumber: 1, occurredAt: new Date() };
  await getMemoryImpoundRepositoryForTests().applyTransition({
    tenantId: ctx.tenantId, processId: ctx.processId, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  await auction.registerEdictAtomic({ ...base, classification: "CONSERVED", edictReference: "EDITAL-1", publishedAt: new Date("2026-06-01T12:00:00Z"), businessDays: 15 });
  await auction.setAppraisalAtomic({ ...base, appraisalAmount: "10000.00", minBidAmount: "5000.00" });
  await auction.prepareAuctionAtomic({ ...base, expectedFrom: "AUCTION_ELIGIBLE" });
  await auction.lotAuctionAtomic({ ...base, expectedFrom: "AUCTION_PREP" });
  const sell = () => auction.recordSaleAtomic({
    ...base, expectedFrom: "LOTTED", winnerRef: "Arrematante 1", soldAmount: "8000.00", saleNoteReference: "NOTA-1",
    auctionOn: localDateStr(base.occurredAt, "America/Sao_Paulo"),
  });
  conference(ctx, { status: "divergent" });
  await assert.rejects(sell(), reasonIs("auction_gate_unresolved"));
  const state = await auction.getState(ctx.tenantId, ctx.processId);
  assert.deepEqual([state?.status, state?.attempts.length], ["LOTTED", 0], "nada foi gravado");
  conference(ctx, null, "promoted");
  await assert.rejects(sell(), reasonIs("auction_gate_unresolved"));
});

test("conferencia: quem so mostra diz em conferencia", async () => {
  const ctx = await setup(new Date(Date.now() - (3 * 86_400_000 + 3_600_000)));
  const { service } = engine();
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: ctx.tenantId, processId: ctx.processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date(),
  });
  const localToday = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  const show = async () => {
    const process = (await getMemoryImpoundRepositoryForTests().findProcessById(ctx.tenantId, ctx.processId))!;
    const charges = await service.getPublicItemizedSummary(ctx.tenantId, ctx.processId);
    const dossier = toOwnerDossierDto({ process, yard: undefined, charges, plan: undefined, photos: [], now: new Date() });
    return {
      portal: toOwnerPortalProcessDto(process, undefined, await service.getPublicSummary(ctx.tenantId, ctx.processId)).totalDueLabel,
      dossier: [dossier.charges.totalDueLabel, ...dossier.charges.items.map((item) => item.subtotalLabel)],
      statement: toChargeStatementDto(await service.getStatement(actor(ctx.tenantId) as never, ctx.processId, new Date(), localToday)),
    };
  };
  for (const entered of [true, false]) {
    if (!entered) await withoutEntry(ctx);
    for (const check of [null, { status: "divergent" }] as const) {
      conference(ctx, check);
      const { portal, dossier, statement } = await show();
      assert.equal(portal, "Em conferência");
      assert.deepEqual(dossier, ["Em conferência", "Em conferência"]);
      assert.equal(statement.underReviewLabel, "Em conferência");
      assert.equal(statement.projectionBlocked, "no_current_tariff");
      assert.equal(statement.projectionBlockedBy, "legacy_billed_period_unconfirmed");
      assert.equal(statement.lines.length, 1, "o extrato continua mostrando o livro");
    }
    conference(ctx, null, "promoted");
    const { portal, dossier, statement } = await show();
    assert.equal(portal, "Em conferência");
    assert.deepEqual(dossier, ["Em conferência", "Em conferência"]);
    assert.equal(statement.underReviewLabel, "Em conferência");
    assert.equal(statement.projectionBlockedBy, "legacy_billed_period_unconfirmed");
  }
});

test("conferencia: reboque estornado manda lancar como adicional", async () => {
  const ctx = await setup(ENTRY);
  const repo = getMemoryChargeRepositoryForTests();
  const removal = { tenantId: ctx.tenantId, processId: ctx.processId, quantity: "1.00", unitAmount: "150.00", currency: "BRL", occurredAt: EXIT } as const;
  const first = await repo.createManualCharge({ ...removal, kind: "REMOVAL", totalAmount: "150.00" });
  const again = () => repo.createManualCharge({ ...removal, kind: "REMOVAL", totalAmount: "150.00" });
  await assert.rejects(again(), (error: unknown) => reasonIs("removal_already_charged")(error) && !/estornado/.test((error as Error).message));
  await repo.createManualCharge({ ...removal, kind: "ADJUSTMENT", totalAmount: "-150.00", adjustmentOfChargeId: first.id });
  await assert.rejects(again(), (error: unknown) => reasonIs("removal_already_charged")(error) && /adicional, com a descrição "Reboque"/.test((error as Error).message));
});

test("promovido: diaria aguarda conferencia e nao repete dia pago", async () => {
  const ctx = await setup(ENTRY);
  const { service } = engine();
  conference(ctx, null, "promoted");
  assert.deepEqual(await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT), { examined: true, accrued: 0, errors: 1 });
  assert.equal((await lines(ctx)).length, 0);
  conference(ctx, { status: "confirmed", through: "2026-06-14" }, "promoted");
  await service.accrueProcess(ctx.tenantId, ctx.processId, EXIT);
  assert.deepEqual((await lines(ctx)).map((line) => line.refDate), days("2026-06-15", 5));
});
