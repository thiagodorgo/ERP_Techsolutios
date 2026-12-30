import { recipientForStart } from "./helpers/f22-next-fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createChargeServiceWithResolver,
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
  type ChargeService,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext, ManualSettlementReceiptV2, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

// B-FECHA-BALCAO-QUITACAO-TELA, fatia A — a conta da quitação no servidor. Remoção R$ 200,00 e diária R$ 50,00; horários em
// São Paulo (UTC-3). TODO valor esperado foi contado à mão no calendário (Emendas 1 e 2 do plano): nenhum sai da função
// medida.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const FROZEN = at("2026-12-22T10:00");
const PAY = at("2026-12-22T10:05");
const dec = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `2026-12-${String(from + i).padStart(2, "0")}`);

// Os três textos por extenso, SEM importar a lista do código: quem editar um deles quebra aqui.
const SYSTEM_TEXTS = [
  "Estorno de diária sobre-acumulada (reconciliação de liberação)",
  "Estorno de diária sobre-acumulada (correção da data de entrada)",
  "Estorno: diária já cobrada pelo sistema antigo",
] as const;

type OpenInput = {
  readonly model?: "ROLLING_24H" | "CALENDAR";
  readonly cap?: "SIX_MONTHS" | "THIRTY_DAYS_LEGACY";
  readonly removal?: boolean;
  readonly legacyThrough?: string | null;
  readonly timezone?: string;
};

class World {
  readonly tenantId = randomUUID();
  readonly who: ChargeActorContext = {
    tenantId: this.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  readonly catalogId = randomUUID();
  readonly profileId = randomUUID();
  readonly service: ChargeService;
  processId = "";
  accountId = "";
  constructor(service: ChargeService) {
    this.service = service;
  }

  get repo() { return getMemoryChargeRepositoryForTests(); }
  lines(): Promise<readonly ProcessCharge[]> { return this.repo.listCharges({ tenantId: this.tenantId, processId: this.processId }); }
  async daily(date: string): Promise<ProcessCharge> {
    const line = [...(await this.lines())].reverse().find((item) => item.kind === "DAILY" && item.refDate === date);
    assert.ok(line, `há diária de ${date}`);
    return line;
  }
  sweep(now: Date) { return this.service.accrueProcess(this.tenantId, this.processId, now); }
  async patch(fields: Record<string, unknown>): Promise<Date | undefined> {
    const impound = getMemoryImpoundRepositoryForTests();
    const current = (await impound.findProcessById(this.tenantId, this.processId))!;
    impound.seedProcessForTests({ ...current, ...fields });
    return current.enteredAt;
  }
  async freeze(when: Date = FROZEN): Promise<void> {
    await this.sweep(when);
    await this.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: when });
  }
  async correct(entry: string, now: Date): Promise<void> {
    const previous = await this.patch({ enteredAt: at(entry) });
    await this.service.reconcileDailyAccrual(this.tenantId, this.processId, this.who.userId, now, previous);
  }
  async adjust(date: string, cents: number, description?: string): Promise<void> {
    const value = (cents / 100).toFixed(2);
    await this.service.createManual(this.who, this.processId, {
      kind: "ADJUSTMENT", unit_amount: value, total_amount: `-${value}`, adjustment_of_charge_id: (await this.daily(date)).id,
      ...(description === undefined ? {} : { description }),
    });
  }
  async waive(date: string, description?: string): Promise<void> {
    if (description !== undefined) return this.adjust(date, 5_000, description);
    // As dispensas sem descrição destes casos são registros históricos.
    const daily = await this.daily(date);
    const book = this.repo as unknown as { charges: ProcessCharge[] };
    book.charges.push({
      id: randomUUID(), tenantId: this.tenantId, processId: this.processId, kind: "ADJUSTMENT",
      quantity: "1.00", unitAmount: "50.00", totalAmount: "-50.00", currency: daily.currency,
      adjustmentOfChargeId: daily.id, createdAt: PAY, updatedAt: PAY,
    });
  }
  legacy(through: string | null, status: "confirmed" | "divergent" = "confirmed"): void {
    this.repo.setLegacyConferenceForTests(this.tenantId, this.processId, {
      legacyMapped: true,
      latest: { status, checkedAt: new Date(), legacyBilledThrough: through ? new Date(`${through}T00:00:00.000Z`) : null, otherCharges: "none" } as never,
    });
  }
  pay(amount: string, extra: Record<string, unknown> = {}, now: Date = PAY) {
    return this.service.settle(this.who, this.processId, {
      client_action_id: randomUUID(), amount, account_id: this.accountId, payment_method: "pix", occurred_at: PAY.toISOString(), ...extra,
    }, now);
  }
  due(now: Date = PAY) { return this.service.getSettleableDueCents(this.tenantId, this.processId, now).then((value) => value!.dueCents); }
  preview(now: Date = PAY) { return this.service.getSettlementPreview(this.who, this.processId, now); }
  state(now: Date = PAY) { return this.service.getReleaseChargeState(this.tenantId, this.processId, now).then((value) => value!); }
}

function fixedService(): ChargeService {
  return createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 50, currency: "BRL" }) as never);
}

async function open(entry: Date, input: OpenInput = {}, service?: ChargeService): Promise<World> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  const w = new World(service ?? fixedService());
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId: w.tenantId, serviceOrderId: randomUUID(), profileId: w.profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: entry, actorId: undefined,
  });
  w.processId = process.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId: w.tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: entry, actorId: undefined },
    });
  }
  w.repo.setProfileForTests(w.tenantId, w.profileId, {
    scope: "PUBLIC_AGREEMENT", model: input.model ?? "ROLLING_24H", cap: input.cap ?? "SIX_MONTHS", dailyServiceCatalogId: w.catalogId,
  });
  if (input.timezone) w.repo.setTimezoneForTests(w.tenantId, process.id, input.timezone);
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(w.tenantId, w.profileId, []);
  w.accountId = (await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId: w.tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  })).id;
  await setProcessYardAccount(w.tenantId, process.id, w.accountId);
  if (input.legacyThrough !== undefined) w.legacy(input.legacyThrough);
  if (input.removal !== false) {
    await w.repo.createManualCharge({
      tenantId: w.tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: entry,
    });
  }
  return w;
}

async function failure(run: () => Promise<unknown>): Promise<{ status?: number; reason?: string }> {
  try {
    await run();
  } catch (error) {
    const { statusCode, reason } = error as { statusCode?: number; reason?: string };
    if (reason === undefined) throw error;
    return { status: statusCode, reason };
  }
  return { status: 200 };
}

const receiptOf = (result: Awaited<ReturnType<ChargeService["settle"]>>): ManualSettlementReceiptV2 => {
  assert.equal(result.kind, "settlement");
  return (result as { receipt: ManualSettlementReceiptV2 }).receipt;
};
const entriesOf = async (w: World) =>
  (await getMemoryFinancialEntryRepositoryForTests().list({ tenantId: w.tenantId, includeDeleted: false, limit: 100, offset: 0 })).items.length;
const swept = (accrued: number) => ({ examined: true, accrued, errors: 0 });

type Case = {
  readonly label: string;
  readonly build: () => Promise<World>;
  /** Valor certo, em centavos, contado à mão. */
  readonly cents: number;
  /** Dias cobrados, contados no calendário (ausente = conferido só pela quantidade). */
  readonly dates?: readonly string[];
  readonly dailies: number;
  readonly removal?: false;
  /** Diárias a mais que o ato ainda estorna. */
  readonly extra?: number;
};

// Um caso: valor devido, prévia, ato com o valor da prévia, recibo, portão da saída e varredura repetida.
async function check(item: Case): Promise<void> {
  const w = await item.build();
  const money = (item.cents / 100).toFixed(2);
  const extra = item.extra ?? 0;
  assert.equal(await w.due(), item.cents, "valor devido, em centavos");
  assert.equal((await w.state()).overAccruedDailyIds.length, extra, "diárias a mais");
  const preview = await w.preview();
  assert.deepEqual(
    { kind: preview.kind, amount: preview.amount, chargeCount: preview.chargeCount, reversed: preview.reversedDailyCount },
    { kind: "payment", amount: money, chargeCount: item.dailies + (item.removal === false ? 0 : 1), reversed: extra },
  );
  const receipt = receiptOf(await w.pay(preview.amount));
  assert.equal(receipt.amount, money);
  const billed = receipt.lines.filter((line) => line.kind === "DAILY").map((line) => line.refDate!).sort();
  if (item.dates) assert.deepEqual(billed, item.dates);
  assert.equal(billed.length, item.dailies);
  const after = await w.state();
  assert.deepEqual([after.debtsSettled, after.reconciliationConsistent, after.dailyShortfall], [true, true, 0], "o veículo pode sair");
  const size = (await w.lines()).length;
  for (const pass of [1, 2]) assert.deepEqual(await w.sweep(PAY), swept(0), `a varredura ${pass} não lança nada`);
  assert.equal((await w.lines()).length, size);
  assert.equal(await w.due(), 0);
}

type Step = (w: World) => Promise<unknown> | void;
const frozenThen = (entry: string, input: OpenInput = {}, ...steps: readonly Step[]) => async (): Promise<World> => {
  const w = await open(at(entry), input);
  await w.freeze();
  for (const step of steps) await step(w);
  return w;
};
const frozenFrom = (entry: string, input: OpenInput = {}) => frozenThen(entry, input)();
const correct = (entry: string): Step => (w) => w.correct(entry, PAY);
const waive = (date: string, text?: string): Step => (w) => w.waive(date, text);
const discount = (date: string): Step => (w) => w.adjust(date, 2_000, "Desconto");
const E12 = "2026-12-12T09:00";
const E14 = "2026-12-14T09:00";
// Entrada 200 dias antes do congelamento, corrigida para 2 dias depois: teto de 30 diárias.
const OLD_ENTRY = "2026-06-05T09:00";
const OLD_ENTRY_LATER = "2026-06-07T09:00";
const capped = { cap: "THIRTY_DAYS_LEGACY" } as const;
const legacyOnly = { removal: false, legacyThrough: "2026-12-14" } as const;

test("estornada: tabela de casos da emenda 1", async (t) => {
  const cases: readonly Case[] = [
    { label: "caso 1: entrada 12/12, sem correção", build: frozenThen(E12), cents: 70_000, dates: dec(12, 21), dailies: 10 },
    { label: "caso 2: 12 → 14/12 com a liberação aberta", build: frozenThen(E12, {}, correct(E14)), cents: 60_000, dates: dec(14, 21), dailies: 8 },
    { label: "caso 3: 12 → 13/12", build: frozenThen(E12, {}, correct("2026-12-13T09:00")), cents: 65_000, dates: dec(13, 21), dailies: 9 },
    { label: "caso 4: 14 → 12/12", build: frozenThen(E14, {}, correct(E12)), cents: 70_000, dates: dec(12, 21), dailies: 10 },
    { label: "caso 5: 12 → 14 → 12/12", build: frozenThen(E12, {}, correct(E14), correct(E12)), cents: 70_000, dates: dec(12, 21), dailies: 10 },
    { label: "caso 6: 12/12 09:00 → 14/12 15:00", build: frozenThen(E12, {}, correct("2026-12-14T15:00")), cents: 55_000, dates: dec(14, 20), dailies: 7, extra: 1 },
    { label: "caso 7: 12 → 14/12, 15/12 com desconto de 20", build: frozenThen(E12, {}, discount("2026-12-15"), correct(E14)), cents: 58_000, dates: dec(14, 21), dailies: 8 },
    { label: "caso 8: desconto de 20 em 15/12, sem correção", build: frozenThen(E12, {}, discount("2026-12-15")), cents: 68_000, dates: dec(12, 21), dailies: 10 },
    { label: "caso 9: 12 → 14/12, 13/12 com desconto de 20", build: frozenThen(E12, {}, discount("2026-12-13"), correct(E14)), cents: 60_000, dates: dec(14, 21), dailies: 8 },
    {
      label: "caso 10: 12 → 14/12 em 20/12, antes de iniciar", cents: 60_000, dates: dec(14, 21), dailies: 8,
      build: async () => {
        const w = await open(at(E12));
        await w.sweep(at("2026-12-20T10:00"));
        await w.correct(E14, at("2026-12-20T10:05"));
        await w.freeze();
        return w;
      },
    },
    { label: "caso 11: dia civil, 12 → 14/12", build: frozenThen(E12, { model: "CALENDAR" }, correct(E14)), cents: 65_000, dates: dec(14, 22), dailies: 9 },
    { label: "caso 15: sistema antigo até 14/12, sem remoção", build: frozenThen(E12, legacyOnly), cents: 35_000, dates: dec(15, 21), dailies: 7, removal: false },
    { label: "caso 16: sistema antigo até 14/12, entrada 12 → 16/12", build: frozenThen(E12, legacyOnly, correct("2026-12-16T09:00")), cents: 30_000, dates: dec(16, 21), dailies: 6, removal: false },
  ];
  for (const item of cases) await t.test(item.label, () => check(item));

  await t.test("caso 14: 14 → 12/12 depois de 600 pagos cobra só 12 e 13", async () => {
    const w = await frozenFrom(E14);
    assert.equal(receiptOf(await w.pay("600.00")).amount, "600.00");
    await w.correct(E12, PAY);
    assert.equal(await w.due(), 10_000);
    assert.equal((await w.preview()).amount, "100.00");
    const receipt = receiptOf(await w.pay("100.00"));
    assert.deepEqual(receipt.lines.map((line) => line.refDate).sort(), dec(12, 13));
  });

  await t.test("caso 17: sistema antigo em conferência não se cobra", async () => {
    const w = await frozenFrom(E12, legacyOnly);
    w.legacy("2026-12-14", "divergent");
    const refused = { status: 409, reason: "legacy_billed_period_unconfirmed" };
    assert.deepEqual(await failure(() => w.pay("350.00")), refused);
    assert.deepEqual(await failure(() => w.preview()), refused);
  });
});

test("dispensa: tabela de casos da emenda 2", async (t) => {
  const cases: readonly Case[] = [
    { label: "caso 18: 15/12 dispensada; 12 → 14/12", build: frozenThen(E12, {}, waive("2026-12-15", "Dispensa autorizada"), correct(E14)), cents: 55_000, dates: [...dec(14, 14), ...dec(16, 21)], dailies: 7 },
    { label: "caso 19: 13/12 dispensada; 12 → 14/12", build: frozenThen(E12, {}, waive("2026-12-13", "Dispensa autorizada"), correct(E14)), cents: 60_000, dates: dec(14, 21), dailies: 8 },
    { label: "caso 20: 15/12 dispensada sem descrição; 12 → 14/12 15:00", build: frozenThen(E12, {}, waive("2026-12-15"), correct("2026-12-14T15:00")), cents: 50_000, dates: [...dec(14, 14), ...dec(16, 20)], dailies: 6, extra: 1 },
    {
      label: "caso 21: 15/12 dispensada antes de iniciar, sem correção", cents: 65_000, dates: [...dec(12, 14), ...dec(16, 21)], dailies: 9,
      build: async () => {
        const w = await open(at(E12));
        await w.sweep(at("2026-12-20T10:00"));
        await w.waive("2026-12-15", "Dispensa autorizada");
        await w.sweep(at("2026-12-20T11:00"));
        await w.freeze();
        return w;
      },
    },
    { label: "caso 22: teto 30, entrada 2 dias depois, um dia dispensado", build: frozenThen(OLD_ENTRY, capped, waive("2026-06-20", "Dispensa autorizada"), correct(OLD_ENTRY_LATER)), cents: 165_000, dailies: 29 },
    { label: "caso 23: 13/12 dispensada; 12 → 14 → 12/12", build: frozenThen(E12, {}, waive("2026-12-13"), correct(E14), correct(E12)), cents: 65_000, dates: [...dec(12, 12), ...dec(14, 21)], dailies: 9 },
    { label: "caso 24: 21/12 dispensada; 14/12 09:00 → 12/12 15:00", build: frozenThen(E14, {}, waive("2026-12-21", "Dispensa autorizada"), correct("2026-12-12T15:00")), cents: 65_000, dates: dec(12, 20), dailies: 9 },
    {
      label: "caso 25: sistema antigo, conferência 14 → 16 → 12/12", cents: 45_000, dates: dec(13, 21), dailies: 9, removal: false,
      build: frozenThen(E12, legacyOnly, async (w) => {
        const undone = [await w.daily("2026-12-15"), await w.daily("2026-12-16")];
        w.legacy("2026-12-16");
        // O texto literal que a conferência grava (F2 do #1079), por extenso.
        await w.repo.reverseDailyCharges({
          tenantId: w.tenantId, processId: w.processId, description: "Estorno: diária já cobrada pelo sistema antigo", occurredAt: PAY,
          estornos: undone.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
        });
        w.legacy("2026-12-12");
        await w.sweep(PAY);
      }),
    },
    {
      label: "dispensa em duas partes que somam o dia inteiro vale como dispensa", cents: 65_000, dates: [...dec(12, 14), ...dec(16, 21)], dailies: 9,
      build: frozenThen(E12, {}, discount("2026-12-15"), (w) => w.adjust("2026-12-15", 3_000, "Complemento da dispensa")),
    },
  ];
  for (const item of cases) await t.test(item.label, () => check(item));
});

test("dispensa: lancamento manual nao usa texto do sistema", async () => {
  const w = await frozenFrom(E12);
  const before = (await w.lines()).length;
  for (const text of SYSTEM_TEXTS) {
    for (const typed of [text, `  ${text} `]) {
      assert.deepEqual(await failure(() => w.waive("2026-12-15", typed)), { status: 422, reason: "reserved_description" }, typed);
    }
  }
  assert.equal((await w.lines()).length, before, "nada foi gravado");
  await w.waive("2026-12-15", "Dispensa autorizada");
  assert.equal((await w.lines()).length, before + 1, "texto livre passa");
});

test("dispensa: estorno automatico so grava texto da lista", async () => {
  // Lido do livro, por extenso: os textos que a quitação e a correção da entrada gravam de fato.
  const w = await frozenThen(E12, {}, correct("2026-12-14T15:00"))();
  await w.pay("550.00");
  const texts = (await w.lines()).filter((line) => line.kind === "ADJUSTMENT").map((line) => line.description);
  assert.deepEqual(texts, [SYSTEM_TEXTS[1], SYSTEM_TEXTS[1], SYSTEM_TEXTS[0]]);
  // Um quarto caminho automático, com texto que a lista não conhece, quebra antes de gravar.
  const other = await frozenFrom(E12);
  const before = (await other.lines()).length;
  const line = await other.daily("2026-12-15");
  await assert.rejects(
    other.repo.reverseDailyCharges({
      tenantId: other.tenantId, processId: other.processId, description: "Estorno por outro motivo", occurredAt: PAY,
      estornos: [{ dailyChargeId: line.id, currency: line.currency }],
    }),
    /SYSTEM_DAILY_REVERSAL_TEXTS/,
  );
  assert.equal((await other.lines()).length, before);
});

test("data: hoje vale agora, ontem vale o fim do dia, amanha recusa", async () => {
  // Entrada 20/12 09:00, congelado em 22/12 10:00: 49 horas, 2 diárias, R$ 300.
  const act = async (day: string, now: Date) => {
    const w = await frozenFrom("2026-12-20T09:00");
    const body = { client_action_id: randomUUID(), occurred_at: day };
    return { w, body, receipt: receiptOf(await w.pay("300.00", body, now)) };
  };
  const today = await act("2026-12-22", PAY);
  assert.equal(today.receipt.amount, "300.00");
  assert.equal(today.receipt.paidAt, PAY.toISOString(), "hoje vale agora");
  const late = at("2026-12-23T08:00");
  assert.equal((await act("2026-12-22", late)).receipt.paidAt, "2026-12-23T02:59:59.999Z", "ontem vale o fim de ontem em São Paulo");

  // Virada do dia: 22/12 23:30 em São Paulo já é dia 23 em UTC. O dia é o do Financeiro.
  const night = at("2026-12-22T23:30");
  assert.equal((await act("2026-12-22", night)).receipt.paidAt, night.toISOString());
  const midnight = at("2026-12-23T00:00");
  assert.equal((await act("2026-12-23", midnight)).receipt.paidAt, midnight.toISOString());
  assert.equal((await act("2026-12-22", midnight)).receipt.paidAt, "2026-12-23T02:59:59.999Z");
  for (const [day, now] of [["2026-12-23", PAY], ["2026-12-23", night], ["2027-01-01", PAY]] as const) {
    const w = await frozenFrom("2026-12-20T09:00");
    const label = `${day} em ${now.toISOString()}`;
    assert.deepEqual(await failure(() => w.pay("300.00", { occurred_at: day }, now)), { status: 422, reason: "settlement_date_in_future" }, label);
    assert.equal(await entriesOf(w), 0, label);
  }
  const invalid = await frozenFrom("2026-12-20T09:00");
  assert.deepEqual(await failure(() => invalid.pay("300.00", { occurred_at: "2026-02-30" })), { status: 400, reason: "invalid_date" });

  // Reenvio no dia seguinte: o mesmo corpo devolve o mesmo recibo, sem segundo recebimento.
  const again = await frozenFrom("2026-12-20T09:00");
  const body = { client_action_id: randomUUID(), occurred_at: "2026-12-22" };
  const first = receiptOf(await again.pay("300.00", body));
  const replay = await again.pay("300.00", body, late);
  assert.equal((replay as { replayed: boolean }).replayed, true);
  assert.deepEqual(receiptOf(replay), first);
  assert.equal(await entriesOf(again), 1);
});

// C1c — CA-10: o dinheiro entra no caixa aberto agora; data de outro dia é recusada antes de gravar.
test("dinheiro: so com a data de hoje; pix segue aceitando dia anterior", async () => {
  const late = at("2026-12-23T08:00");
  const refused = { status: 422, reason: "settlement_cash_date_not_today" };
  for (const day of ["2026-12-22", "2026-12-22T23:59:59-03:00", "2026-12-24T00:00:00-03:00"]) {
    const w = await frozenFrom("2026-12-20T09:00");
    assert.deepEqual(await failure(() => w.pay("300.00", { payment_method: "cash", occurred_at: day }, late)), refused, day);
    assert.equal(await entriesOf(w), 0, `${day}: nada foi gravado`);
    assert.equal((await w.lines()).some((line) => line.settledAt !== undefined), false, day);
  }
  const pix = await frozenFrom("2026-12-20T09:00");
  assert.equal(receiptOf(await pix.pay("300.00", { payment_method: "pix", occurred_at: "2026-12-22" }, late)).amount, "300.00");

  // Hoje, com a data, com o instante de hoje ou sem data nenhuma. 23:30 em São Paulo já é o dia seguinte em UTC.
  const night = at("2026-12-22T23:30");
  for (const extra of [{ occurred_at: "2026-12-22" }, { occurred_at: "2026-12-22T09:00:00-03:00" }, { occurred_at: undefined }]) {
    const w = await frozenFrom("2026-12-20T09:00");
    assert.equal(receiptOf(await w.pay("300.00", { payment_method: "cash", ...extra }, night)).paymentMethod, "cash", JSON.stringify(extra));
  }

  // Reenvio no dia seguinte: devolve o recibo de ontem, sem segundo recebimento.
  const again = await frozenFrom("2026-12-20T09:00");
  const body = { client_action_id: randomUUID(), payment_method: "cash", occurred_at: "2026-12-22" };
  const first = receiptOf(await again.pay("300.00", body));
  const replay = await again.pay("300.00", body, late);
  assert.equal((replay as { replayed: boolean }).replayed, true);
  assert.deepEqual(receiptOf(replay), first);
  assert.equal(await entriesOf(again), 1);
});

test("data: antes do congelamento o servidor recusa", async () => {
  const w = await frozenFrom(E12);
  const refused = { status: 422, reason: "settlement_date_before_freeze" };
  // Sem a recusa, 17/12 aceitaria menos do que o congelado: as diárias depois da data sairiam da conta.
  for (const [day, amount] of [["2026-12-17T00:00:00-03:00", "400.00"], ["2026-12-17", "450.00"], ["2026-12-21", "650.00"], ["2026-12-21T23:59:59-03:00", "650.00"]] as const) {
    assert.deepEqual(await failure(() => w.pay(amount, { occurred_at: day })), refused, day);
  }
  assert.equal(await entriesOf(w), 0, "nada foi gravado");
  assert.equal((await w.lines()).some((line) => line.settledAt !== undefined || line.kind === "ADJUSTMENT"), false);
  // No dia do congelamento, com hora anterior a ele, vale o valor congelado.
  assert.equal(receiptOf(await w.pay("700.00", { occurred_at: "2026-12-22T08:00:00-03:00" })).amount, "700.00");

  // Ato gravado antes do congelamento: a repetição ainda devolve o recibo dele.
  const old = await open(at(E12));
  const before = at("2026-12-20T10:00");
  await old.sweep(before);
  const body = { client_action_id: randomUUID(), occurred_at: "2026-12-20" };
  const first = receiptOf(await old.pay("600.00", body, before));
  await old.freeze();
  assert.deepEqual(receiptOf(await old.pay("600.00", body)), first);

  // Congelado às 23:30 de São Paulo (dia 23 em UTC): o primeiro dia aceito é 22. Em Manaus, 23:30 já é dia 23 no Financeiro.
  const now = at("2026-12-24T09:00");
  for (const [timezone, frozenAt, firstDay, previous] of [
    ["America/Sao_Paulo", at("2026-12-22T23:30"), "2026-12-22", "2026-12-21"],
    ["America/Manaus", new Date("2026-12-22T23:30:00-04:00"), "2026-12-23", "2026-12-22"],
  ] as const) {
    const late = await open(at("2026-12-20T09:00"), { timezone });
    await late.freeze(frozenAt);
    assert.equal(await late.due(now), 30_000, timezone);
    assert.deepEqual(await failure(() => late.pay("300.00", { occurred_at: previous }, now)), refused, timezone);
    assert.equal((await late.preview(now)).earliestPaidOn, firstDay, timezone);
    assert.equal(receiptOf(await late.pay("300.00", { occurred_at: firstDay }, now)).amount, "300.00", timezone);
  }
});

test("parcial: nao estorna diaria fora do recibo", async () => {
  // Liberação NÃO iniciada; 10 diárias lançadas até 22/12 10:00; paga-se só a remoção, com data de 17/12.
  const w = await open(at(E12));
  const now = at("2026-12-22T10:00");
  await w.sweep(now);
  const towOf = async (world: World) => (await world.lines()).find((line) => line.kind === "REMOVAL")!.id;
  const tow = await towOf(w);
  const receipt = receiptOf(await w.pay("200.00", { charge_ids: [tow], occurred_at: "2026-12-17" }, now));
  assert.equal(await w.due(now), 50_000, "as 10 diárias continuam devidas");
  assert.deepEqual([receipt.estornoCount, [...receipt.chargeIds]], [0, [tow]]);
  assert.equal(receiptOf(await w.pay("500.00", { occurred_at: "2026-12-22" }, now)).amount, "500.00", "o ato final cobra as 10");

  // Com diária a mais de verdade: na parcial ela fica; o ato que cobre tudo a acerta.
  const extra = await frozenThen(E12, {}, correct("2026-12-14T15:00"))();
  assert.equal(receiptOf(await extra.pay("200.00", { charge_ids: [await towOf(extra)] })).estornoCount, 0);
  assert.equal((await extra.preview()).reversedDailyCount, 1);
  const final = receiptOf(await extra.pay("350.00"));
  assert.deepEqual([final.amount, final.estornoCount], ["350.00", 1]);
  assert.equal((await extra.state()).debtsSettled, true);
});

test("recibo: diaria estornada fica fora", async () => {
  const w = await frozenThen(E12, {}, correct(E14))();
  // Na base o ato só aceita 500 e o período começa em 12/12: o valor devido é a primeira asserção.
  const due = ((await w.due()) / 100).toFixed(2);
  const receipt = receiptOf(await w.pay(due));
  assert.deepEqual(receipt.billingPeriod, { start: "2026-12-14", end: "2026-12-21" });
  assert.equal(receipt.amount, "600.00");
  assert.deepEqual(receipt.lines.map((line) => line.kind).sort(), [...Array<string>(8).fill("DAILY"), "REMOVAL"]);
  assert.equal(receipt.lines.some((line) => line.amount === "0.00"), false);
  const pending = (await w.lines()).filter((line) => line.kind !== "ADJUSTMENT" && line.settledAt === undefined);
  assert.deepEqual(pending, [], "toda linha em aberto fica carimbada, inclusive as estornadas");
  assert.equal(receipt.settledCount, 11);

  // Escolher à mão as 9 linhas pagáveis equivale ao ato total; pedir uma estornada é recusado.
  const other = await frozenThen(E12, {}, correct(E14))();
  const reversed = (await other.daily("2026-12-12")).id;
  const payable = (await other.lines())
    .filter((line) => line.kind !== "ADJUSTMENT" && !["2026-12-12", "2026-12-13"].includes(line.refDate ?? ""))
    .map((line) => line.id);
  assert.deepEqual(await failure(() => other.pay("600.00", { charge_ids: [...payable, reversed] })), { status: 409, reason: "invalid_charge_selection" });
  assert.equal(receiptOf(await other.pay("600.00", { charge_ids: payable })).settledCount, 11);
});

test("previa: o valor mostrado e o valor aceito", async (t) => {
  await t.test("simples: forma completa da resposta", async () => {
    const w = await frozenFrom("2026-12-20T09:00");
    assert.deepEqual(await w.preview(), {
      kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 0,
      account: { id: w.accountId, name: "Conta do pátio" }, accountProblem: null,
      today: "2026-12-22", earliestPaidOn: "2026-12-22", cashSessionOpen: null, dailyPending: null,
    });
    assert.equal(receiptOf(await w.pay("300.00")).amount, "300.00");
    const done = await w.preview();
    assert.deepEqual([done.kind, done.amount, done.chargeCount], ["nothing_due", "0.00", 0]);
  });

  await t.test("diária além do congelamento fica fora: a guia soma, o ato não cobra", async () => {
    const w = await frozenThen(E12, {}, correct("2026-12-14T15:00"))();
    assert.equal((await w.service.getStatement(w.who, w.processId, PAY)).balance, "600.00");
    assert.equal((await w.preview()).amount, "550.00");
    assert.deepEqual(await failure(() => w.pay("600.00")), { status: 409, reason: "amount_mismatch" });
    assert.equal(receiptOf(await w.pay("550.00")).amount, "550.00");
  });

  await t.test("com parte já paga", async () => {
    const w = await frozenFrom("2026-12-20T09:00");
    const removal = (await w.lines()).find((line) => line.kind === "REMOVAL")!;
    await w.pay("200.00", { charge_ids: [removal.id] });
    const preview = await w.preview();
    assert.deepEqual([preview.amount, preview.chargeCount], ["100.00", 2]);
    assert.equal(receiptOf(await w.pay("100.00")).amount, "100.00");
  });

  await t.test("devido zero com diária a acertar", async () => {
    const w = await frozenThen("2026-12-21T09:00", { removal: false }, correct("2026-12-21T15:00"))();
    const preview = await w.preview();
    assert.deepEqual([preview.kind, preview.amount, preview.chargeCount, preview.reversedDailyCount], ["reconciliation", "0.00", 0, 1]);
    const result = await w.service.settle(w.who, w.processId, { client_action_id: randomUUID(), amount: preview.amount, occurred_at: "2026-12-22" }, PAY);
    assert.deepEqual([result.kind, result.kind === "reconciliation" && result.estornoCount], ["reconciliation", 1]);
    assert.equal((await w.preview()).kind, "nothing_due");
    assert.equal((await w.state()).debtsSettled, true);
  });

  await t.test("antes de iniciar a liberação, a data mais antiga é hoje", async () => {
    const w = await open(at("2026-12-20T09:00"));
    await w.sweep(FROZEN);
    const night = await w.preview(at("2026-12-22T23:30"));
    assert.deepEqual([night.amount, night.today, night.earliestPaidOn], ["300.00", "2026-12-22", "2026-12-22"]);
  });

  await t.test("não grava nada, nem na trilha", async () => {
    const w = await frozenThen(E12, {}, correct("2026-12-14T15:00"))();
    const picture = async () => ({
      lines: await w.lines(),
      process: await getMemoryImpoundRepositoryForTests().findProcessById(w.tenantId, w.processId),
      entries: await entriesOf(w),
    });
    const before = await picture();
    await w.preview();
    assert.deepEqual(await picture(), before);
  });

  await t.test("problema na conta do pátio: a conta não aparece e o valor continua", async (t) => {
    const yards = getMemoryYardRepositoryForTests();
    const accounts = getMemoryFinancialAccountRepositoryForTests();
    const withAccount = async (fields: { currency: string; isActive: boolean } | null) => {
      const w = await frozenFrom("2026-12-20T09:00");
      const yardId = (await getMemoryImpoundRepositoryForTests().findProcessById(w.tenantId, w.processId))!.yardId!;
      if (fields) {
        const account = await accounts.create({ tenantId: w.tenantId, name: `Outra ${randomUUID()}`, kind: "bank", openingBalance: 0, status: "active", ...fields } as never);
        await yards.updateYard({ tenantId: w.tenantId, yardId, financialAccountId: account.id });
      } else {
        // Simula uma conta vinculada indisponível no leitor sem violar o cadastro do pátio.
        const findById = accounts.findById.bind(accounts);
        t.mock.method(accounts, "findById", (tenantId: string, accountId: string) =>
          tenantId === w.tenantId && accountId === w.accountId ? Promise.resolve(undefined) : findById(tenantId, accountId));
      }
      const preview = await w.preview();
      return [preview.account, preview.accountProblem, preview.amount];
    };
    assert.deepEqual(await withAccount(null), [null, "yard_account_missing", "300.00"]);
    assert.deepEqual(await withAccount({ currency: "BRL", isActive: false }), [null, "yard_account_inactive", "300.00"]);
    assert.deepEqual(await withAccount({ currency: "USD", isActive: true }), [null, "account_currency_mismatch", "300.00"]);
  });

  await t.test("processo na lista do leilão", async () => {
    const w = await frozenFrom("2026-12-20T09:00");
    await w.patch({ status: "LOTTED" });
    assert.deepEqual(await failure(() => w.preview()), { status: 409, reason: "settle_after_auction_list" });
  });
});

// ── pelo produto: liberação e correção da entrada de verdade (relógio real; entradas relativas a agora) ─────────────────
async function live(ago: number, input: OpenInput = {}): Promise<World> {
  const w = await open(new Date(Date.now() - ago), input, createMemoryChargeService());
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId: w.tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId: w.tenantId, priceTableId: table.id, serviceCatalogId: w.catalogId, name: "Diária", billingMode: "DAILY", unitPrice: 50, currency: "BRL", origin: "test", status: "active",
  });
  assert.equal((await w.sweep(new Date())).errors, 0);
  return w;
}

const releaseActor = (w: World) => ({
  tenantId: w.tenantId, userId: w.who.userId, roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process", "release:approve"],
}) as never;

async function start(w: World) {
  const release = createMemoryReleaseService();
  await release.start(releaseActor(w), w.processId, recipientForStart);
  // Telefone e rua de quem retira: a saída passa a exigi-los (#1061).
  await release.setRecipient(releaseActor(w), w.processId, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
  await release.approve(releaseActor(w), w.processId, { authority_reference: "AUT", ...(await attachReleaseDocument(releaseActor(w), w.processId)) });
  await release.setRecipient(releaseActor(w), w.processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
  return async () => (await release.consume(releaseActor(w), w.processId)).release.status;
}

async function correctLive(w: World, days: number): Promise<void> {
  const impound = createMemoryImpoundService();
  const requester: ImpoundActorContext = { tenantId: w.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId: w.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] };
  await impound.grantLateEntry(approver, { requester_user_id: requester.userId, reason: "Documento recebido após conferência" });
  const entered = (await getMemoryImpoundRepositoryForTests().findProcessById(w.tenantId, w.processId))!.enteredAt!;
  await impound.update(requester, w.processId, { entered_at: new Date(entered.getTime() + days * DAY).toISOString(), entry_date_reason: "Correção documental" });
}

const payNow = (w: World, amount: string) =>
  w.service.settle(w.who, w.processId, { client_action_id: randomUUID(), amount, account_id: w.accountId, payment_method: "pix" });

test("estornada: inicia depois de corrigir e nao deixa pendencia na guia", async (t) => {
  const guide = async (w: World) => (await w.service.getStatement(w.who, w.processId)).overAccruedDailies;
  await t.test("a guia não aponta diária a mais depois da correção", async () => {
    const w = await live(10 * DAY + HOUR);
    await correctLive(w, 2);
    assert.equal(await guide(w), 0);
  });
  await t.test("a liberação inicia, o ato cobra 600 e o veículo sai", async () => {
    const w = await live(10 * DAY + HOUR);
    await correctLive(w, 2);
    const consume = await start(w);
    assert.equal(await w.due(new Date()), 60_000);
    assert.equal((await w.preview(new Date())).amount, "600.00");
    await payNow(w, "600.00");
    assert.equal(await guide(w), 0, "nem depois do ato");
    assert.equal(await consume(), "COMPLETED");
  });
});

test("teto: corrigir a entrada com a liberacao aberta lanca o fim do teto", async (t) => {
  await t.test("caso 12: cobra 1700 e o veículo sai", async () => {
    const w = await live(200 * DAY + HOUR, capped);
    const consume = await start(w);
    await correctLive(w, 2);
    assert.equal(await w.due(new Date()), 170_000);
    assert.equal((await w.preview(new Date())).amount, "1700.00");
    await payNow(w, "1700.00");
    assert.equal(await consume(), "COMPLETED");
  });

  await t.test("caso 13: corrigida antes de iniciar, também 1700", async () => {
    const w = await frozenFromCorrected();
    assert.equal(await w.due(), 170_000);
    assert.equal((await w.preview()).amount, "1700.00");
    assert.equal(receiptOf(await w.pay("1700.00")).amount, "1700.00");
  });

  await t.test("com diária estornada já paga, não lança", async () => {
    const w = await frozenFrom(OLD_ENTRY, capped);
    await w.pay("1700.00");
    await w.correct(OLD_ENTRY_LATER, PAY);
    assert.equal((await w.lines()).filter((line) => line.kind === "DAILY").length, 30);
    assert.equal(await w.due(), 0);
  });
});

async function frozenFromCorrected(): Promise<World> {
  const w = await open(at(OLD_ENTRY), capped);
  await w.sweep(at("2026-12-20T10:00"));
  await w.correct(OLD_ENTRY_LATER, at("2026-12-20T10:05"));
  await w.freeze();
  return w;
}
