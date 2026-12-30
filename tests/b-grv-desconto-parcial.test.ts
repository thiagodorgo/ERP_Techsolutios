import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ChargeService, createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { createDefaultChargeCommentsService } from "../src/modules/charging/charge.comments.js";
import { toChargeStatementDto } from "../src/modules/charging/charge.dto.js";
import type { ChargeActorContext, ManualSettlementReceiptV2, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

// B-GRV-DESCONTO-PARCIAL, fatia F2 — a diária se escolhe pelo dia, e o desconto segue o dia. Remoção R$ 200,00 e diária
// R$ 50,00; congelado em 22/12/2026 10:00 de São Paulo. TODO valor e TODO dia esperado foi contado à mão no calendário:
// voltas de 24 horas entre a entrada e o congelamento, e o desconto de cada dia. Nenhum sai da função medida.

const at = (local: string): Date => new Date(`${local}:00-03:00`);
const FROZEN = at("2026-12-22T10:00");
const PAY = at("2026-12-22T10:05");
const days = (month: string, from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `2026-${month}-${String(from + i).padStart(2, "0")}`);
const dec = (from: number, to: number): string[] => days("12", from, to);
const D = (day: number): string => dec(day, day)[0]!;
const swept = (accrued: number) => ({ examined: true, accrued, errors: 0 });

type OpenInput = { readonly cap?: "SIX_MONTHS" | "THIRTY_DAYS_LEGACY"; readonly freeAllowance?: number; readonly legacyThrough?: string };

class World {
  readonly tenantId = randomUUID();
  readonly who: ChargeActorContext = {
    tenantId: this.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  /** Tarifa da diária, em reais. */
  price = 50;
  readonly service: ChargeService = createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: this.price, currency: "BRL" }) as never);
  processId = "";
  accountId = "";

  get repo() { return getMemoryChargeRepositoryForTests(); }
  lines(): Promise<readonly ProcessCharge[]> { return this.repo.listCharges({ tenantId: this.tenantId, processId: this.processId }); }
  async daily(date: string): Promise<ProcessCharge> {
    const line = [...(await this.lines())].reverse().find((item) => item.kind === "DAILY" && item.refDate === date);
    assert.ok(line, `há diária de ${date}`);
    return line;
  }
  async adjustmentsOf(date: string) {
    const target = (await this.daily(date)).id;
    return (await this.lines()).filter((line) => line.adjustmentOfChargeId === target).map((line) => [line.description, line.totalAmount]);
  }
  sweep(now: Date = PAY) { return this.service.accrueProcess(this.tenantId, this.processId, now); }
  async patch(fields: Record<string, unknown>): Promise<Date | undefined> {
    const impound = getMemoryImpoundRepositoryForTests();
    const current = (await impound.findProcessById(this.tenantId, this.processId))!;
    impound.seedProcessForTests({ ...current, ...fields });
    return current.enteredAt;
  }
  async correct(entry: string, now: Date = PAY): Promise<void> {
    const previous = await this.patch({ enteredAt: at(entry) });
    await this.service.reconcileDailyAccrual(this.tenantId, this.processId, this.who.userId, now, previous);
  }
  async adjust(date: string, cents: number, description = "Ajuste autorizado"): Promise<void> {
    await this.service.createManual(this.who, this.processId, {
      kind: "ADJUSTMENT", unit_amount: (Math.abs(cents) / 100).toFixed(2), total_amount: (cents / 100).toFixed(2),
      adjustment_of_charge_id: (await this.daily(date)).id, description,
    });
  }
  legacy(through: string): void {
    this.repo.setLegacyConferenceForTests(this.tenantId, this.processId, {
      legacyMapped: true,
      latest: { status: "confirmed", checkedAt: new Date(), legacyBilledThrough: new Date(`${through}T00:00:00.000Z`), otherCharges: "none" } as never,
    });
  }
  due(now: Date = PAY) { return this.service.getSettleableDueCents(this.tenantId, this.processId, now).then((value) => value!.dueCents); }
  preview() { return this.service.getSettlementPreview(this.who, this.processId, PAY); }
  state(now: Date = PAY) { return this.service.getReleaseChargeState(this.tenantId, this.processId, now).then((value) => value!); }
  guide() { return this.service.getStatement(this.who, this.processId, PAY); }
  async pay(amount: string): Promise<ManualSettlementReceiptV2> {
    const result = await this.service.settle(this.who, this.processId, {
      client_action_id: randomUUID(), amount, account_id: this.accountId, payment_method: "pix", occurred_at: PAY.toISOString(),
    }, PAY);
    assert.equal(result.kind, "settlement");
    return (result as { receipt: ManualSettlementReceiptV2 }).receipt;
  }
  undo(settlementId: string) {
    return this.service.reverseSettlement(this.who, this.processId, settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada por engano" });
  }
}

async function open(entry: string, input: OpenInput = {}): Promise<World> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const w = new World();
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId: w.tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: at(entry), actorId: undefined,
  });
  w.processId = process.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId: w.tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(entry), actorId: undefined },
    });
  }
  w.repo.setProfileForTests(w.tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: input.cap ?? "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
    ...(input.freeAllowance === undefined ? {} : { dailyFreeAllowance: input.freeAllowance }),
  });
  w.accountId = (await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId: w.tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  })).id;
  await setProcessYardAccount(w.tenantId, process.id, w.accountId);
  if (input.legacyThrough !== undefined) {
    w.legacy(input.legacyThrough);
  } else {
    await w.repo.createManualCharge({
      tenantId: w.tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: at(entry),
    });
  }
  return w;
}

type Step = (w: World) => Promise<unknown> | void;
/** Lança as diárias até o congelamento, abre a liberação e segue os passos. */
async function frozen(entry: string, input: OpenInput, ...steps: readonly Step[]): Promise<World> {
  const w = await open(entry, input);
  await w.sweep(FROZEN);
  await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: FROZEN });
  for (const step of steps) await step(w);
  return w;
}
const correct = (entry: string): Step => (w) => w.correct(entry);
const adjust = (date: string, cents: number): Step => (w) => w.adjust(date, cents);

const E12 = "2026-12-12T09:00";
const E12_LATER = "2026-12-12T15:00";
const E14 = "2026-12-14T09:00";
const cap30 = { cap: "THIRTY_DAYS_LEGACY" } as const;
const legacyOnly = { legacyThrough: D(14) } as const;

/** Caso 13: a conferência do sistema antigo muda; os dias que ele já cobrou são estornados com o texto que ela grava. */
const legacyCheck = (through: string, undone: readonly string[]): Step => async (w) => {
  const lines = await Promise.all(undone.map((date) => w.daily(date)));
  w.legacy(through);
  if (lines.length > 0) {
    await w.repo.reverseDailyCharges({
      tenantId: w.tenantId, processId: w.processId, description: "Estorno: diária já cobrada pelo sistema antigo", occurredAt: PAY,
      estornos: lines.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
    });
  }
  await w.sweep();
};

/** Caso 10: como a versão antiga deixou o livro, o dia dispensado E relançado cheio. */
const relaunchedByOldVersion = (date: string): Step => async (w) => {
  const line = await w.daily(date);
  (w.repo as unknown as { charges: ProcessCharge[] }).charges.push({
    ...line, id: randomUUID(), periodSeq: (await w.repo.maxDailyPeriodSeq(w.tenantId, w.processId)) + 1,
  });
};

type Case = {
  readonly label: string;
  readonly build: () => Promise<World>;
  /** Valor certo, em centavos, contado à mão. */
  readonly cents: number;
  /** Dias cobrados no recibo, contados no calendário. */
  readonly dates: readonly string[];
  readonly removal?: false;
  /** Diárias a mais que o ato ainda estorna. */
  readonly extra?: number;
};

// Um caso: valor devido, guia, prévia, ato com o valor da prévia, recibo, portão da saída e varredura repetida.
async function check(item: Case): Promise<void> {
  const w = await item.build();
  const money = (item.cents / 100).toFixed(2);
  const extra = item.extra ?? 0;
  assert.equal(await w.due(), item.cents, "valor devido, em centavos");
  assert.deepEqual(await w.sweep(), swept(0), "nada ficou por lançar");
  assert.equal((await w.guide()).overAccruedDailies, extra, "diárias a mais na guia");
  const preview = await w.preview();
  assert.deepEqual(
    { kind: preview.kind, amount: preview.amount, chargeCount: preview.chargeCount, reversed: preview.reversedDailyCount },
    { kind: "payment", amount: money, chargeCount: item.dates.length + (item.removal === false ? 0 : 1), reversed: extra },
  );
  const receipt = await w.pay(preview.amount);
  assert.equal(receipt.amount, money);
  assert.deepEqual(receipt.lines.filter((line) => line.kind === "DAILY").map((line) => line.refDate!).sort(), [...item.dates].sort());
  await canLeave(w);
}

async function canLeave(w: World): Promise<void> {
  const after = await w.state();
  assert.deepEqual([after.debtsSettled, after.reconciliationConsistent, after.dailyShortfall], [true, true, 0], "o veículo pode sair");
  const size = (await w.lines()).length;
  for (const pass of [1, 2]) assert.deepEqual(await w.sweep(), swept(0), `a varredura ${pass} não lança nada`);
  assert.equal((await w.lines()).length, size);
  assert.equal(await w.due(), 0);
}

const CASE_1 = () => frozen(E14, {}, correct(E12), adjust(D(13), -5_000), correct(E12_LATER));
const CASE_2 = () => frozen(E14, {}, correct(E12), adjust(D(13), -2_000), correct(E12_LATER));

test("desconto: tabela de casos", async (t) => {
  const cases: readonly Case[] = [
    // 12/12 15:00 a 22/12 10:00: 9 voltas (12 a 20). O 13 dispensado: 200 + 8 × 50.
    { label: "caso 1: 14 → 12/12 09:00; 13 dispensado; → 12/12 15:00", build: CASE_1, cents: 60_000, dates: [D(12), ...dec(14, 20)], extra: 1 },
    // 200 + 8 × 50 + 30.
    { label: "caso 2: igual, 13 com desconto de 20", build: CASE_2, cents: 63_000, dates: dec(12, 20), extra: 1 },
    // O 21 saiu do período, e o desconto era dele: 200 + 9 × 50.
    { label: "caso 3: igual, o desconto é no 21, antes das correções", build: () => frozen(E14, {}, adjust(D(21), -2_000), correct(E12), correct(E12_LATER)), cents: 65_000, dates: dec(12, 20), extra: 1 },
    { label: "caso 4: igual, sem desconto; o recibo traz 12 a 20", build: () => frozen(E14, {}, correct(E12), correct(E12_LATER)), cents: 65_000, dates: dec(12, 20), extra: 1 },
    // 12/12 09:00: 10 voltas (12 a 21). 200 + 9 × 50 + 30.
    { label: "caso 5: 13 com desconto de 20; 12 → 14 → 12/12", build: () => frozen(E12, {}, adjust(D(13), -2_000), correct(E14), correct(E12)), cents: 68_000, dates: dec(12, 21) },
    { label: "caso 6: ida e volta duas vezes", build: () => frozen(E12, {}, adjust(D(13), -2_000), correct(E14), correct(E12), correct(E14), correct(E12)), cents: 68_000, dates: dec(12, 21) },
    { label: "caso 7: 21 com desconto de 20; 14/12 09:00 → 12/12 15:00", build: () => frozen(E14, {}, adjust(D(21), -2_000), correct(E12_LATER)), cents: 65_000, dates: dec(12, 20), extra: 1 },
    // Limite declarado: sem ajuste em nenhum dos dois dias, a diária do 21 segue cobrindo o 12. O valor é o mesmo.
    { label: "caso 8: igual, sem desconto", build: () => frozen(E14, {}, correct(E12_LATER)), cents: 65_000, dates: dec(13, 21) },
    // Teto 30, de 03/06 a 02/07: 200 + 30 × 50. O 04/07, cheio, cobre o 03/06; o 03/07, com desconto, não cobre ninguém.
    {
      label: "caso 9: teto 30, 03/07 com desconto de 20; 05/06 → 03/06", cents: 170_000, extra: 1,
      build: () => frozen("2026-06-05T09:00", cap30, adjust("2026-07-03", -2_000), correct("2026-06-03T09:00")),
      dates: [...days("06", 4, 30), ...days("07", 1, 2), "2026-07-04"],
    },
    // 10 voltas, o 15 dispensado: 200 + 9 × 50.
    { label: "caso 10: 15 dispensado e já relançado cheio pela versão antiga", build: () => frozen(E12, {}, adjust(D(15), -5_000), relaunchedByOldVersion(D(15))), cents: 65_000, dates: [...dec(12, 14), ...dec(16, 21)], extra: 1 },
    // 14 a 21: 200 + 7 × 50 + 30.
    { label: "caso 11: 15 com desconto de 20; 12 → 14/12", build: () => frozen(E12, {}, adjust(D(15), -2_000), correct(E14)), cents: 58_000, dates: dec(14, 21) },
    // 200 + 9 × 50 + 60.
    { label: "caso 12: 13 com acréscimo de 10; 12 → 14 → 12/12", build: () => frozen(E12, {}, adjust(D(13), 1_000), correct(E14), correct(E12)), cents: 71_000, dates: dec(12, 21) },
    // 13 a 21, sem remoção: 8 × 50 + 30.
    {
      label: "caso 13: sistema antigo, conferência 14 → 16 → 12/12; 15 com desconto de 20", cents: 43_000, dates: dec(13, 21), removal: false,
      build: () => frozen(E12, legacyOnly, adjust(D(15), -2_000), legacyCheck(D(16), [D(15), D(16)]), legacyCheck(D(12), [])),
    },
    // O 13 fica em 20 (50 − 20 − 10). 13/12 09:00: 9 voltas (13 a 21). 200 + 8 × 50 + 20.
    {
      label: "caso 14: 13 com 20; 12 → 14 → 12/12; mais 10 no 13; → 14/12 15:00 → 13/12 09:00", cents: 62_000, dates: dec(13, 21),
      build: () => frozen(E12, {}, adjust(D(13), -2_000), correct(E14), correct(E12), adjust(D(13), -1_000), correct("2026-12-14T15:00"), correct("2026-12-13T09:00")),
    },
    // 9 voltas menos 1 de franquia: 8 diárias (12 a 19). 200 + 8 × 50.
    { label: "caso 15: franquia 1; 20 com desconto de 20; 14/12 09:00 → 12/12 15:00", build: () => frozen(E14, { freeAllowance: 1 }, adjust(D(20), -2_000), correct(E12_LATER)), cents: 60_000, dates: dec(12, 19), extra: 1 },
    // 12/12 23:50: 9 voltas (12 a 20). O 21, cheio, cobre o 12. 200 + 8 × 50 + 30.
    { label: "caso 16: 13/12 00:10 → 12/12 23:50; 13 com desconto de 20", build: () => frozen("2026-12-13T00:10", {}, adjust(D(13), -2_000), correct("2026-12-12T23:50")), cents: 63_000, dates: dec(13, 21) },
    // Teto 30, de 05/06 a 04/07: 200 + 29 × 50 + 30. O 05/07, cheio, cobre o 05/06; o 06/06 volta com o desconto dele.
    {
      label: "caso 17: teto 30, 06/06 com desconto de 20; 05 → 07 → 05/06", cents: 168_000, extra: 1,
      build: () => frozen("2026-06-05T09:00", cap30, adjust("2026-06-06", -2_000), correct("2026-06-07T09:00"), correct("2026-06-05T09:00")),
      dates: [...days("06", 6, 30), ...days("07", 1, 5)],
    },
    // Antigo cobrou até 14; 12/12 15:00 deve 12 a 20: 15 a 20, sem remoção. 6 × 50.
    { label: "caso 18: antigo até 14/12; 21 com desconto de 20; 12/12 09:00 → 15:00", build: () => frozen(E12, legacyOnly, adjust(D(21), -2_000), correct(E12_LATER)), cents: 30_000, dates: dec(15, 20), removal: false, extra: 1 },
    // 9 voltas (12 a 20). O 12 volta com 30 e o 21, cheio, cobre o 13. 200 + 8 × 50 + 30.
    { label: "caso 19: 12 com desconto de 20; 12 → 14 → 12/12 15:00", build: () => frozen(E12, {}, adjust(D(12), -2_000), correct(E14), correct(E12_LATER)), cents: 63_000, dates: [D(12), ...dec(14, 21)] },
    // 200 + 8 × 50 + 60.
    { label: "caso 20: igual, com acréscimo de 10 no 12", build: () => frozen(E12, {}, adjust(D(12), 1_000), correct(E14), correct(E12_LATER)), cents: 66_000, dates: [D(12), ...dec(14, 21)] },
  ];
  for (const item of cases) await t.test(item.label, () => check(item));
});

test("desconto: o ajuste mantido e um so, e o segundo desconto conta uma vez", async () => {
  const w = await frozen(E12, {}, adjust(D(13), -2_000), correct(E14), correct(E12));
  assert.deepEqual(await w.adjustmentsOf(D(13)), [["Ajuste mantido do dia 13/12/2026", "-20.00"]]);
  const size = (await w.lines()).length;
  await w.correct(E12);
  await w.sweep();
  assert.equal((await w.lines()).length, size, "repetir não grava nada");
  // Mais 10 no mesmo dia, e outra ida e volta: 30 ao todo, numa linha só.
  await w.adjust(D(13), -1_000);
  await w.correct(E14);
  await w.correct(E12);
  assert.deepEqual(await w.adjustmentsOf(D(13)), [["Ajuste mantido do dia 13/12/2026", "-30.00"]]);
  assert.equal(await w.due(), 67_000, "200 + 9 × 50 + 20");
  // A tarifa caiu para 15 antes da volta: o desconto de 30 para no valor do dia. 200 + o 12 a 15 + o 13 a zero + 8 × 50.
  await w.correct(E14);
  w.price = 15;
  await w.correct(E12);
  assert.deepEqual(await w.adjustmentsOf(D(13)), [["Ajuste mantido do dia 13/12/2026", "-15.00"]]);
  assert.equal(await w.due(), 61_500);
});

test("desconto: desconto na diaria que cobre outro dia vale, e o veiculo sai", async () => {
  // Caso 8: o 21, cheio, cobre o 12. Com a liberação aberta, 20 de desconto nele: 200 + 8 × 50 + 30, pago e fora.
  const w = await frozen(E14, {}, correct(E12_LATER), adjust(D(21), -2_000));
  assert.equal((await w.preview()).amount, "630.00");
  await w.pay("630.00");
  await canLeave(w);
});

test("desconto: diaria paga fica como esta", async (t) => {
  // 14/12 09:00, 8 voltas (14 a 21), o 21 com desconto de 20: 200 + 7 × 50 + 30 = 580 pagos.
  const paid = async () => {
    const w = await frozen(E14, {}, adjust(D(21), -2_000));
    const receipt = await w.pay("580.00");
    return { w, receipt };
  };
  await t.test("580 pagos; → 12/12 15:00 cobra só mais 50", async () => {
    const { w } = await paid();
    const before = (await w.lines()).filter((line) => line.settledAt);
    await w.correct(E12_LATER); // 9 voltas; pagas 8, falta 1
    assert.equal(await w.due(), 5_000);
    const after = await w.lines();
    assert.deepEqual(before.map((line) => after.find((item) => item.id === line.id)), before, "nenhuma linha paga mudou");
    assert.equal(after.some((line) => line.kind === "ADJUSTMENT" && line.description !== "Ajuste autorizado"), false, "nenhuma paga foi estornada");
    assert.equal((await w.pay("50.00")).amount, "50.00");
    await canLeave(w);
  });

  await t.test("desfeitos os dois recibos, volta a dever os 630 já recebidos", async () => {
    const { w, receipt } = await paid();
    await w.correct(E12_LATER);
    const second = await w.pay("50.00");
    await w.undo(second.settlementId);
    assert.equal(await w.due(), 5_000);
    await w.undo(receipt.settlementId);
    assert.equal(await w.due(), 63_000);
    await w.pay("630.00");
    await canLeave(w);
  });

  await t.test("a paga cobre primeiro o dia sem ajuste: o 12 volta por 30, não por 50", async () => {
    // 12 com desconto de 20; 12 → 14/12: 14 a 21, 8 × 50 + 200 = 600 pagos. → 12/12 15:00: 9 voltas (12 a 20).
    // Pagas 14 a 20 e o 21, que cobre o 13. Falta o 12, com o desconto dele: 30.
    const w = await frozen(E12, {}, adjust(D(12), -2_000), correct(E14));
    await w.pay("600.00");
    await w.correct(E12_LATER);
    assert.equal(await w.due(), 3_000);
    assert.deepEqual((await w.pay("30.00")).lines.map((line) => line.refDate), [D(12)]);
    await canLeave(w);
  });
});

test("estorno: recusa pelo dia, nao pela posicao", async (t) => {
  for (const [label, build, amount] of [["caso 1", CASE_1, "600.00"], ["caso 2", CASE_2, "630.00"]] as const) {
    await t.test(`${label} pago pode ser desfeito, reabre ${amount} e se paga de novo pelo mesmo valor`, async () => {
      const w = await build();
      for (const round of [1, 2, 3]) {
        const receipt = await w.pay(amount);
        await w.undo(receipt.settlementId);
        assert.equal(await w.due(), Number(amount) * 100, `volta ${round}`);
      }
      await w.pay(amount);
      await canLeave(w);
    });
  }

  await t.test("dia sem diária viva, coberto pela de outro dia, não impede: caso 8 com o 12 e o 13 estornados antes", async () => {
    // 12 → 14 → 12/12 15:00, sem ajuste: 12 e 13 estornados; o 21 cobre o 12 e o 13 é relançado. 200 + 9 × 50.
    const w = await frozen(E12, {}, correct(E14), correct(E12_LATER));
    await w.undo((await w.pay("650.00")).settlementId);
    assert.equal(await w.due(), 65_000);
  });

  await t.test("dia devido com todas as diárias estornadas pelo sistema, e sem como lançar, recusa", async () => {
    const w = await frozen(E12, {}, adjust(D(15), -2_000));
    const receipt = await w.pay("680.00");
    const line = await w.daily(D(16));
    await w.repo.reverseDailyCharges({
      tenantId: w.tenantId, processId: w.processId, description: "Estorno de diária sobre-acumulada (correção da data de entrada)", occurredAt: PAY,
      estornos: [{ dailyChargeId: line.id, currency: line.currency }],
    });
    // Sem serviço de diária o dia 16 não pode ser lançado: desfazer deixaria o devido menor do que é.
    const context = w.repo.loadAccrualContext.bind(w.repo);
    w.repo.loadAccrualContext = async (tenantId, processId) => ({ ...(await context(tenantId, processId))!, dailyServiceCatalogId: undefined });
    try {
      await w.patch({ status: "ACTIVE_CUSTODY" });
      const before = await w.lines();
      await assert.rejects(w.undo(receipt.settlementId), (error: { statusCode?: number; reason?: string }) =>
        error.statusCode === 409 && /daily/.test(error.reason ?? ""));
      assert.deepEqual(await w.lines(), before, "a recusa não muda o livro");
    } finally {
      w.repo.loadAccrualContext = context;
    }
  });
});

test("dispensa: o dia dispensado pelo gestor nunca volta a ser cobrado", async (t) => {
  // Pago no sábado 19/12 e registrado na segunda 21/12: a conta corre até o REGISTRO, e o gestor dispensa os dias a mais.
  // Entrada 14/12 09:00, congelado em 22/12 10:00: 14 a 21. Dispensados 19, 20 e 21: 200 + 5 × 50.
  const waived = [adjust(D(19), -5_000), adjust(D(20), -5_000), adjust(D(21), -5_000)];
  await t.test("sem correção", () => check({ label: "", build: () => frozen(E14, {}, ...waived), cents: 45_000, dates: dec(14, 18) }));
  await t.test("ida e volta da entrada", () =>
    check({ label: "", build: () => frozen(E14, {}, ...waived, correct("2026-12-20T09:00"), correct(E14)), cents: 45_000, dates: dec(14, 18) }));
  // 12/12 15:00: 12 a 20, menos 19 e 20: 7 × 50. O 21, fora do período, não cobre nem é cobrado.
  await t.test("14/12 09:00 → 12/12 15:00", () =>
    check({ label: "", build: () => frozen(E14, {}, ...waived, correct(E12_LATER)), cents: 55_000, dates: dec(12, 18) }));
  // O mesmo com a dispensa feita em duas partes, a segunda depois da volta.
  await t.test("desconto que volta e se completa vira dispensa", () =>
    check({
      label: "", cents: 65_000, dates: [D(12), ...dec(14, 21)],
      build: () => frozen(E12, {}, adjust(D(13), -2_000), correct(E14), correct(E12), adjust(D(13), -3_000), correct(E14), correct(E12)),
    }));
});

test("teto: dias retirados ja dispensados, o fim do teto e lancado (nota da F1)", async () => {
  // Teto 30, 01 e 02/04 dispensados; 01/04 → 03/04: devidos 03/04 a 02/05, 30 × 50 + 200.
  await check({
    label: "", cents: 170_000, dates: [...days("04", 3, 30), ...days("05", 1, 2)],
    build: () => frozen("2026-04-01T09:00", cap30, adjust("2026-04-01", -5_000), adjust("2026-04-02", -5_000), correct("2026-04-03T09:00")),
  });
});

// Sorteio com semente fixa. A régua não usa nenhuma função do produto: conta as voltas de 24 horas e guarda o ajuste de cada
// DIA; o devido é 200 mais, por dia devido, 50 e o ajuste dele.
function random(seed: number): (limit: number) => number {
  let value = seed;
  return (limit) => {
    value = (value * 48_271) % 2_147_483_647;
    return value % limit;
  };
}
function dueDays(entry: string, limit: number): string[] {
  const turns = Math.floor((FROZEN.getTime() - at(entry).getTime()) / 86_400_000);
  const [year, month, day] = entry.slice(0, 10).split("-").map(Number) as [number, number, number];
  return Array.from({ length: Math.min(turns, limit) }, (_, i) => new Date(Date.UTC(year, month - 1, day + i)).toISOString().slice(0, 10));
}

test("sorteio: o valor depende dos dias, nao da ordem das correcoes", async () => {
  for (const [input, limit, firstDay, month, span] of [[{}, 1_000, 10, "12", 8], [cap30, 30, 1, "06", 8]] as const) {
    for (let seed = 1; seed <= 60; seed += 1) {
      const pick = random(seed * 7_919);
      const anyEntry = (): string => `2026-${month}-${String(firstDay + pick(span)).padStart(2, "0")}T${["00:10", "09:00", "10:00", "15:00", "23:50"][pick(5)]}`;
      let entry = anyEntry();
      const trail = [entry];
      const w = await frozen(entry, input);
      const adjusted = new Map<string, number>();
      for (let step = 2 + pick(6); step > 0; step -= 1) {
        if (pick(2) === 0) {
          entry = anyEntry();
          trail.push(`→ ${entry}`);
          await w.correct(entry);
        } else {
          // A pessoa ajusta um dia devido que tem a própria diária em aberto.
          const live = (await w.lines()).filter((line) => line.kind === "DAILY").map((line) => line.refDate!);
          const options = dueDays(entry, limit).filter((date) => live.includes(date));
          const date = options[pick(options.length)]!;
          const covers = (await w.adjustmentsOf(date)).some(([text]) => /^Estorno/.test(text ?? ""));
          const cents = [-500, -2_000, -5_000, 1_000][pick(4)]!;
          if (covers || (adjusted.get(date) ?? 0) + cents < -5_000 || adjusted.get(date) === -5_000) continue;
          adjusted.set(date, (adjusted.get(date) ?? 0) + cents);
          trail.push(`${date} ${cents}`);
          await w.adjust(date, cents);
        }
      }
      const expected = 20_000 + dueDays(entry, limit).reduce((sum, date) => sum + 5_000 + (adjusted.get(date) ?? 0), 0);
      const label = `semente ${seed}, teto ${limit}: ${trail.join("; ")}`;
      assert.equal(await w.due(), expected, label);
      assert.deepEqual(await w.sweep(), swept(0), label);
      const amount = (expected / 100).toFixed(2);
      assert.equal((await w.preview()).amount, amount, label);
      await w.undo((await w.pay(amount)).settlementId);
      assert.equal(await w.due(), expected, `desfeita: ${label}`);
      await w.pay(amount);
      await canLeave(w);
    }
  }
});

test("T-G02: desconto respeita o líquido do encargo na guia, prévia e quitação", async () => {
  const w = await frozen(E14, {});
  const daily = await w.daily(D(14));
  const removal = (await w.lines()).find((line) => line.kind === "REMOVAL");
  assert.ok(removal);
  const additional = await w.service.createManual(w.who, w.processId, {
    kind: "ADDITIONAL", unit_amount: "12.50", description: "Serviço adicional",
  });

  await w.adjust(D(14), -500, "Desconto parcial");
  const before = await w.lines();
  for (const [target, discount, maximum] of [
    [daily, "45.01", /45,00/], [removal, "200.01", /valor líquido do transporte/], [additional, "12.51", /12,50/],
  ] as const) {
    await assert.rejects(w.service.createManual(w.who, w.processId, {
      kind: "ADJUSTMENT", adjustment_of_charge_id: target.id, unit_amount: discount,
      total_amount: `-${discount}`, description: "Desconto solicitado",
    }), { statusCode: 422, message: maximum }, target.kind);
    assert.deepEqual(await w.lines(), before);
  }
  assert.equal((await w.guide()).balance, "607.50");
  assert.equal((await w.preview()).amount, "607.50");
  const receipt = await w.pay("607.50");
  assert.equal(receipt.amount, "607.50");
  assert.equal(receipt.lines.find((line) => line.chargeId === daily.id)?.amount, "45.00");
  assert.equal(receipt.lines.find((line) => line.chargeId === additional.id)?.amount, "12.50");
});

test("P-DISPENSA: redução que zera a diária exige descrição e não grava na recusa", async () => {
  const w = await frozen(E14, {});
  const daily = await w.daily(D(14));
  const before = await w.lines();
  for (const description of [undefined, "   "]) {
    await assert.rejects(w.service.createManual(w.who, w.processId, {
      kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00",
      adjustment_of_charge_id: daily.id, description,
    }), { statusCode: 422, reason: "daily_waiver_description_required" });
    assert.deepEqual(await w.lines(), before);
  }
  await w.adjust(D(14), -5000, "Dispensa autorizada");
  assert.equal(await w.due(), 55000);
});

test("P-DIARIA: diária gratuita cobre o dia e não exige quitação", async () => {
  const w = await open(E14, legacyOnly);
  w.price = 0;
  assert.deepEqual(await w.sweep(at("2026-12-16T10:00")), swept(1));
  assert.deepEqual(await w.sweep(at("2026-12-16T10:00")), swept(0));
  const lines = await w.lines();
  assert.deepEqual(lines.map((line) => [line.refDate, line.totalAmount]), [[D(15), "0.00"]]);
  const state = await w.state(at("2026-12-16T10:00"));
  assert.equal(state.dailyShortfall, 0);
  assert.equal(state.debtsSettled, true);
  assert.equal((await w.service.getSettlementPreview(w.who, w.processId, at("2026-12-16T10:00"))).kind, "nothing_due");
});

test("P-DIARIA: prévia sinaliza diárias com preço ainda não lançadas, sem gravar", async () => {
  const w = await open(E14);
  const before = await w.lines();
  const preview = await w.preview();
  assert.equal(preview.amount, "200.00");
  assert.equal(preview.dailyPending?.code, "DAILY_POSTING_PENDING");
  assert.deepEqual(await w.lines(), before);
  await w.sweep();
  assert.equal((await w.preview()).dailyPending, null);
});

test("P-DIARIA: acréscimo manual não reativa uma diária estornada pelo sistema", async () => {
  const w = await frozen(E12, {}, correct(E14), correct(E12_LATER));
  const before = await w.lines();
  const reversed = before.find((line) => line.kind === "DAILY" && line.refDate === D(13));
  assert.ok(reversed);
  assert.ok(before.some((line) => line.adjustmentOfChargeId === reversed.id && line.description?.startsWith("Estorno")));
  await assert.rejects(w.service.createManual(w.who, w.processId, {
    kind: "ADJUSTMENT", unit_amount: "10.00", total_amount: "10.00",
    adjustment_of_charge_id: reversed.id, description: "Acréscimo autorizado",
  }), { statusCode: 409, reason: "daily_system_reversed" });
  assert.deepEqual(await w.lines(), before);
});

test("T-G02-histórico: guia, termo, prévia e quitação devolvem o mesmo saldo no livro antigo", async () => {
  const w = await frozen(E14, {});
  const daily = await w.daily(D(14));
  const adjustment: ProcessCharge = {
    ...daily, id: randomUUID(), kind: "ADJUSTMENT", periodSeq: undefined, adjustmentOfChargeId: daily.id,
    unitAmount: "60.00", totalAmount: "-60.00", description: "Desconto antigo",
  };
  (w.repo as unknown as { charges: ProcessCharge[] }).charges.push(adjustment);
  const statement = toChargeStatementDto(await w.guide());
  assert.equal(statement.total, "540.00", "total histórico assinado do livro");
  assert.equal(statement.balance, "550.00", "o excedente não reduz os demais encargos");
  assert.equal((await w.state()).settledTotal, "550.00", "o valor que a nova liberação retrata segue o devido dos encargos");
  assert.equal(statement.lines.find((line) => line.id === adjustment.id)?.totalAmount, "-60.00");
  assert.equal(statement.lines.find((line) => line.id === daily.id)?.paymentNotRequired, true);
  // As quatro portas concordam: prévia e quitação devolvem os R$ 550,00 dos outros encargos.
  assert.equal((await w.preview()).amount, "550.00");
  const receipt = await w.pay("550.00");
  assert.equal(receipt.amount, "550.00");
  // O desconto excedente não passa para outro encargo: a diária descontada não entra no recibo.
  assert.equal(receipt.lines.find((line) => line.chargeId === daily.id), undefined);
  // O livro antigo não é reescrito: o desconto histórico permanece intacto.
  const after = await w.lines();
  assert.equal(after.find((line) => line.id === adjustment.id)?.totalAmount, "-60.00");
  assert.equal(after.find((line) => line.id === adjustment.id)?.description, "Desconto antigo");
});

test("P-DIARIA: estorno do sistema e desconto manual não encobrem líquido negativo", async () => {
  const w = await frozen(E14, {});
  const daily = await w.daily(D(14));
  await w.repo.reverseDailyCharges({
    tenantId: w.tenantId, processId: w.processId,
    description: "Estorno de diária sobre-acumulada (correção da data de entrada)",
    occurredAt: PAY, estornos: [{ dailyChargeId: daily.id, currency: daily.currency }],
  });
  // Livro gravado pela versão antiga, antes da validação do lançamento.
  (w.repo as unknown as { charges: ProcessCharge[] }).charges.push({
    ...daily, id: randomUUID(), kind: "ADJUSTMENT", periodSeq: undefined,
    unitAmount: "10.00", totalAmount: "-10.00", adjustmentOfChargeId: daily.id, description: "Desconto antigo",
  });
  const before = await w.lines();
  await assert.rejects(w.sweep(), { statusCode: 409, reason: "daily_net_negative" });
  assert.deepEqual(await w.lines(), before);
});

test("P-M03-03-F5: subtotais simulados fecham com o total das linhas projetadas", async () => {
  const w = await open(E14);
  const before = await w.lines();
  const current = toChargeStatementDto(await w.guide());
  assert.equal(current.projectedSubtotals, null);
  const projected = toChargeStatementDto(await w.service.getStatement(w.who, w.processId, PAY, D(22)));
  assert.equal(projected.total, "200.00");
  assert.equal(projected.projectedTotal, "400.00");
  assert.deepEqual(projected.projectedSubtotals, [
    { kind: "DAILY", kindLabel: "Diária", total: "400.00" },
  ]);
  assert.equal(projected.projectedLines?.length, 8);
  assert.deepEqual(await w.lines(), before);
});

test("P-M03-03D: observação usa o mesmo limite de caracteres do banco", async () => {
  const w = await open(E14);
  const comments = await createDefaultChargeCommentsService();
  const body = "🚙".repeat(2000);
  const created = await comments.create(w.who, w.processId, { body });
  assert.equal(created.body, body);
  await assert.rejects(comments.create(w.who, w.processId, { body: body + "a" }),
    { statusCode: 400, reason: "field_too_long" });
  assert.deepEqual((await comments.list(w.who, w.processId)).map((comment) => comment.id), [created.id]);
});
