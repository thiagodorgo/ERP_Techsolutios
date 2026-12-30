// B-LEG-M03-08a, Emenda 1 — estornar uma quitação deixa em aberto TUDO o que o veículo deve naquele instante: nem dia
// zerado que ainda é devido, nem dia em dobro, nem dia perdido. Remoção R$ 200,00 e diária R$ 50,00, voltas de 24 horas,
// horários em São Paulo. Todo valor foi contado à mão no calendário (tabela dos 14 casos no plano); nenhum sai da função
// medida. A prova em banco é a suíte -db irmã.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createChargeServiceWithResolver,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { SETTLEMENT_DAILY_REVERSAL_TEXT, dailyNetCents } from "../src/modules/charging/charge.repository.js";
import { deriveCompetencia } from "../src/config/business-time.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createDefaultFinancialEntryService, getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialPeriodCloseRepositoryForTests, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

const at = (local: string): Date => new Date(`${local}:00-03:00`);
const NOW = "2026-12-22T10:00";

type Options = { readonly entry?: string; readonly cap?: "THIRTY_DAYS_LEGACY"; readonly removal?: false; readonly legacyThrough?: string };

afterEach(() => mock.timers.reset());

const clock = (local: string): void => mock.timers.setTime(at(local).getTime());

async function open(options: Options = {}) {
  mock.timers.enable({ apis: ["Date"], now: at(NOW) });
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID();
  const who: ChargeActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
  // 50 na entrada; quando `raisedOn` existe, 60 para quem consultar a tarifa DAQUELE dia em diante.
  const tariff: { published: boolean; raisedOn?: string } = { published: true };
  const service = createChargeServiceWithResolver(async ({ date }) => {
    if (!tariff.published) return undefined;
    const raised = tariff.raisedOn !== undefined && new Date(date as never).getTime() >= at(`${tariff.raisedOn}T00:00`).getTime();
    return { id: randomUUID(), unitPrice: raised ? 60 : 50, currency: "BRL" } as never;
  });
  const impound = getMemoryImpoundRepositoryForTests();
  const repo = getMemoryChargeRepositoryForTests();
  const entry = at(options.entry ?? "2026-12-12T09:00");
  const profileId = randomUUID();
  const { id: processId } = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: entry, actorId: undefined,
  });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: entry, actorId: undefined },
    });
  }
  repo.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: options.cap ?? "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  const conference = (through: string, status: "confirmed" | "divergent"): void =>
    repo.setLegacyConferenceForTests(tenantId, processId, {
      legacyMapped: true,
      latest: { status, checkedAt: new Date(), legacyBilledThrough: new Date(`${through}T00:00:00.000Z`), otherCharges: "none" } as never,
    });
  if (options.legacyThrough) conference(options.legacyThrough, "confirmed");
  if (options.removal !== false) {
    await repo.createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: entry,
    });
  }

  const lines = (): Promise<readonly ProcessCharge[]> => repo.listCharges({ tenantId, processId });
  const patch = async (fields: Record<string, unknown>) => {
    const current = (await impound.findProcessById(tenantId, processId))!;
    impound.seedProcessForTests({ ...current, ...fields });
    return current.enteredAt;
  };
  const w = {
    tenantId,
    tariff,
    conference,
    lines,
    sweep: () => service.accrueProcess(tenantId, processId, new Date()),
    freeze: async () => {
      await w.sweep();
      await patch({ status: "RELEASE_IN_PROGRESS", frozenAt: new Date() });
    },
    correct: async (local: string) => {
      const previous = await patch({ enteredAt: at(local) });
      await service.reconcileDailyAccrual(tenantId, processId, who.userId, new Date(), previous);
    },
    adjust: async (date: string, value: string, description: string) => {
      const target = (await lines()).find((line) => line.kind === "DAILY" && line.refDate === date);
      assert.ok(target, `há diária de ${date}`);
      await service.createManual(who, processId, {
        kind: "ADJUSTMENT", unit_amount: value, total_amount: `-${value}`, adjustment_of_charge_id: target.id, description,
      });
    },
    /** O que a versão antiga fazia na quitação PARCIAL com data para trás: zerava diárias que o recibo não cita. */
    zeroAsOldPartial: async (dates: readonly string[]) => {
      const all = await lines();
      const estornos = all.filter((line) => line.kind === "DAILY" && dates.includes(line.refDate!)).map((line) => ({ dailyChargeId: line.id, currency: "BRL" }));
      assert.equal(await repo.reverseDailyCharges({ tenantId, processId, estornos, description: SETTLEMENT_DAILY_REVERSAL_TEXT, occurredAt: new Date() }), dates.length);
    },
    removalId: async () => (await lines()).find((line) => line.kind === "REMOVAL")!.id,
    month: (local: string, status: "closed" | "reopened") =>
      getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, deriveCompetencia(at(local)), status),
    pay: async (amount: string, occurredAt?: string, chargeIds?: readonly string[]): Promise<string> => {
      const result = await service.settle(who, processId, {
        client_action_id: randomUUID(), amount, account_id: account.id, payment_method: "pix",
        ...(occurredAt ? { occurred_at: occurredAt } : {}), ...(chargeIds ? { charge_ids: chargeIds } : {}),
      });
      assert.equal(result.kind, "settlement");
      return result.kind === "settlement" ? result.receipt.settlementId : "";
    },
    undo: (settlementId: string) =>
      service.reverseSettlement(who, processId, settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada errada" }),
    /** O que o balcão cobra agora, em centavos. */
    due: async () => Math.round(Number((await service.getSettlementPreview(who, processId)).amount) * 100),
    /** O que o livro tem em aberto, em centavos: não pode divergir do que o balcão cobra. */
    openLedger: async () => {
      const all = await lines();
      return all.filter((line) => line.kind !== "ADJUSTMENT" && line.settledAt === undefined).reduce((sum, line) => sum + dailyNetCents(line.id, all), 0);
    },
    /** Dias com diária de valor, cada um uma vez só. */
    chargedDays: async () => {
      const all = await lines();
      const days = all.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, all) > 0).map((line) => line.refDate!);
      assert.equal(new Set(days).size, days.length, "nenhum dia em dobro");
      return days.sort();
    },
    cash: async () => {
      const { items } = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
      return items.reduce((sum, item) => sum + (item.direction === "in" ? 1 : -1) * Math.round(item.amount * 100), 0);
    },
    leaves: async () => (await service.getReleaseChargeState(tenantId, processId))!,
  };
  return w;
}

const december = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => `2026-12-${String(from + index).padStart(2, "0")}`);

test("caso 1: comum, paga 700 e estorna no mesmo dia", async () => {
  const w = await open();
  await w.sweep();
  await w.undo(await w.pay("700.00"));
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [70_000, 70_000, 0]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("caso 2: dois dias depois, o devido já traz os dias que correram", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("700.00");
  clock("2026-12-24T10:00");
  await w.undo(paid);
  assert.equal(await w.due(), 80_000, "200 + 12 diárias, sem esperar a varredura");
  assert.deepEqual(await w.chargedDays(), december(12, 23));
  assert.equal((await w.sweep()).accrued, 0, "a varredura seguinte não repete dia");
  await w.pay("800.00");
  assert.equal(await w.cash(), 80_000);
});

test("caso 3: total com data para trás, estornada antes da varredura, devolve os 5 dias zerados", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("450.00", "2026-12-17"); // dia passado vale o fim do dia: 12 a 16, 5 voltas; 17 a 21 zeradas
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [70_000, 70_000, 0]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("caso 4: igual ao 3, depois da varredura, sem dobro", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("450.00", "2026-12-17");
  assert.equal((await w.sweep()).accrued, 5);
  assert.equal(await w.due(), 25_000, "os 5 dias voltaram a ser devidos");
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.openLedger()], [70_000, 70_000]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("caso 5: os 5 dias pagos em outro recibo continuam pagos", async () => {
  const w = await open();
  await w.sweep();
  const first = await w.pay("450.00", "2026-12-17");
  await w.sweep();
  await w.pay("250.00");
  await w.undo(first);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [45_000, 45_000, 25_000]);
});

test("caso 6: entrada corrigida de 12 para 14/12 depois de pagar", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("700.00");
  await w.correct("2026-12-14T09:00");
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [60_000, 60_000, 0], "14 a 21: 8 dias");
  assert.deepEqual(await w.chargedDays(), december(14, 21));
});

test("caso 7: teto cheio, liberação aberta e entrada corrigida depois de pagar", async () => {
  const w = await open({ entry: "2026-06-05T09:00", cap: "THIRTY_DAYS_LEGACY" });
  await w.freeze();
  const paid = await w.pay("1700.00");
  await w.correct("2026-06-07T09:00");
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.openLedger()], [170_000, 170_000], "200 + 30 diárias, e não 28");
  await w.pay("1700.00");
  const state = await w.leaves();
  assert.deepEqual([state.debtsSettled, state.dailyShortfall], [true, 0], "o veículo pode sair");
});

test("caso 8: a diária dispensada por pessoa continua dispensada", async () => {
  const w = await open();
  await w.sweep();
  await w.adjust("2026-12-15", "50.00", "Dispensa autorizada pela gerência");
  await w.undo(await w.pay("650.00"));
  assert.deepEqual([await w.due(), await w.openLedger()], [65_000, 65_000]);
  assert.equal((await w.sweep()).accrued, 0);
  assert.equal((await w.chargedDays()).includes("2026-12-15"), false);
});

test("caso 9: diárias a mais, zeradas pela quitação, só voltam quando o dia chega", async () => {
  const w = await open();
  clock("2026-12-24T10:00");
  await w.sweep(); // 12 diárias no livro
  clock(NOW);
  await w.undo(await w.pay("700.00"));
  assert.deepEqual([await w.due(), await w.openLedger()], [70_000, 70_000]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
  clock("2026-12-24T10:00");
  await w.sweep();
  assert.equal(await w.due(), 80_000);
});

test("caso 10: desconto lançado depois de pagar é respeitado", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("700.00");
  await w.adjust("2026-12-15", "20.00", "Desconto da gerência");
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.cash()], [68_000, 0]);
});

test("caso 11: os dias que o sistema antigo já cobrou não voltam", async () => {
  const w = await open({ removal: false, legacyThrough: "2026-12-14" });
  await w.sweep();
  await w.undo(await w.pay("350.00"));
  assert.deepEqual([await w.due(), await w.openLedger()], [35_000, 35_000]);
  assert.deepEqual(await w.chargedDays(), december(15, 21));
});

test("caso 12: conferência do antigo reaberta depois de pagar — estorna, e não lança dia nenhum", async () => {
  const w = await open({ removal: false, legacyThrough: "2026-12-14" });
  await w.sweep();
  const paid = await w.pay("350.00");
  w.conference("2026-12-14", "divergent");
  clock("2026-12-23T10:00"); // o dia 22 já venceu, mas quem o lança é a conferência
  await w.undo(paid);
  assert.deepEqual([await w.openLedger(), await w.cash()], [35_000, 0]);
  assert.deepEqual(await w.chargedDays(), december(15, 21));
});

test("caso 12-B: conferência reaberta com a liberação aberta — o que falta lançar é da conferência, e não recusa", async () => {
  const w = await open({ removal: false, legacyThrough: "2026-12-14" });
  await w.freeze();
  const paid = await w.pay("350.00");
  w.conference("2026-12-14", "divergent");
  await w.undo(paid);
  assert.deepEqual([await w.openLedger(), await w.cash()], [35_000, 0]);
  assert.deepEqual(await w.chargedDays(), december(15, 21));
});

test("caso C-N1: a diária que volta usa a tarifa da entrada, como a varredura", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("450.00", "2026-12-17");
  w.tariff.raisedOn = "2026-12-18"; // 60 de 18/12 em diante: o veículo que já estava no pátio segue em 50
  await w.undo(paid);
  assert.deepEqual([await w.due(), await w.openLedger()], [70_000, 70_000], "e não 740");
});

test("caso C-N2: mês fechado recusa inteiro e nenhum dia é lançado", async () => {
  const w = await open({ entry: "2026-11-25T09:00" }); // 25/11 a 21/12: 27 dias
  await w.sweep();
  const paid = await w.pay("450.00", "2026-11-30"); // 25 a 29/11: 5 dias; os outros 22 foram zerados
  const before = JSON.stringify([await w.lines(), await w.cash()]);
  for (const month of [NOW, "2026-11-30T10:00"]) {
    w.month(month, "closed");
    await assert.rejects(w.undo(paid), (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "period_closed");
    assert.equal(JSON.stringify([await w.lines(), await w.cash()]), before);
    w.month(month, "reopened");
  }
  await w.undo(paid);
  assert.equal(await w.due(), 155_000, "200 + 27 diárias");
});

test("caso C-N3: parcial antiga que zerou diárias, e depois a total", async () => {
  const w = await open();
  await w.sweep();
  const partial = await w.pay("200.00", undefined, [await w.removalId()]);
  await w.zeroAsOldPartial(december(17, 21));
  assert.equal((await w.sweep()).accrued, 5);
  const total = await w.pay("500.00");
  await w.undo(partial);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [20_000, 20_000, 50_000], "as diárias seguem pagas na total");
  await w.undo(total);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [70_000, 70_000, 0]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("caso C-N4: estorna a segunda quitação com a primeira em pé", async () => {
  const w = await open();
  await w.sweep();
  await w.pay("200.00", undefined, [await w.removalId()]);
  const second = await w.pay("500.00");
  await w.undo(second);
  assert.deepEqual([await w.due(), await w.openLedger(), await w.cash()], [50_000, 50_000, 20_000]);
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("o ato que recusa depois de lançar os dias desfaz também os dias", async () => {
  const w = await open();
  await w.sweep();
  const paid = await w.pay("450.00", "2026-12-17");
  const before = JSON.stringify([await w.lines(), await w.cash()]);
  const { items } = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId: w.tenantId, includeDeleted: false, limit: 10, offset: 0 });
  const finance = { tenantId: w.tenantId, userId: randomUUID(), roles: ["finance"], permissions: [] };
  await grantOrganizationScope(finance.tenantId, finance.userId);
  await (await createDefaultFinancialEntryService()).reconcile(finance, items[0]!.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
  await assert.rejects(w.undo(paid), (error: { reason?: string }) => error.reason === "entry_reconciled");
  assert.equal(JSON.stringify([await w.lines(), await w.cash()]), before);
});

for (const [label, prepare] of [
  ["caso 13: dia zerado pela quitação e sem tarifa para voltar", async (w: Awaited<ReturnType<typeof open>>) => {
    await w.sweep();
    return w.pay("450.00", "2026-12-17");
  }],
  ["caso 14: liberação aberta, faltam dias e não há tarifa", async (w: Awaited<ReturnType<typeof open>>) => {
    await w.freeze();
    const paid = await w.pay("1700.00");
    await w.correct("2026-06-07T09:00");
    return paid;
  }],
] as const) {
  test(`${label}: recusa e nada muda`, async () => {
    const w = await open(label.startsWith("caso 14") ? { entry: "2026-06-05T09:00", cap: "THIRTY_DAYS_LEGACY" } : {});
    const paid = await prepare(w);
    w.tariff.published = false;
    const before = JSON.stringify([await w.lines(), await w.cash()]);
    await assert.rejects(w.undo(paid), (error: { statusCode?: number; reason?: string }) => error.statusCode === 409 && error.reason === "reversal_needs_daily_review");
    assert.equal(JSON.stringify([await w.lines(), await w.cash()]), before);
    w.tariff.published = true;
    await w.undo(paid);
    assert.equal(await w.due(), label.startsWith("caso 14") ? 170_000 : 70_000, "com a tarifa de volta, o mesmo estorno passa");
  });
}
