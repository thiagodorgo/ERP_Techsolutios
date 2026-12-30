// B-PAGOU-PARA-DIARIA (F1) — quitou tudo, a diária para no dia do pagamento; a quitação desfeita, com o veículo no pátio, faz
// a conta voltar desde aquele dia. Remoção R$ 200,00 e diária R$ 50,00, horários em São Paulo. Todo valor foi contado à mão
// no calendário; nenhum sai da função medida. Corrida, isolamento e a rota estão na suíte -db irmã.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  computeReleaseChargeState,
  createChargeServiceWithResolver,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { dailyNetCents } from "../src/modules/charging/charge.repository.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createDefaultFinancialEntryService, getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

const at = (local: string): Date => new Date(`${local}:00-03:00`);
const ENTRY = "2026-12-12T09:00";
const PAID = "2026-12-22T10:00"; // 10 voltas de 24 horas depois da entrada
const DAY = 86_400_000;

type Model = "ROLLING_24H" | "CALENDAR" | "DATE_BASED";
type Options = { readonly model?: Model; readonly cap?: "THIRTY_DAYS_LEGACY"; readonly outside?: true };

afterEach(() => mock.timers.reset());

async function open(options: Options = {}) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: at(ENTRY) });
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID();
  const who: ChargeActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
  const service = createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 50, currency: "BRL" }) as never);
  const impound = getMemoryImpoundRepositoryForTests();
  const repo = getMemoryChargeRepositoryForTests();
  const profileId = randomUUID();
  const { id: processId } = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: at(ENTRY), actorId: undefined,
  });
  const enter = async (local: string): Promise<void> => {
    for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
      await impound.applyTransition({
        tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(local), actorId: undefined },
      });
    }
  };
  if (!options.outside) await enter(ENTRY);
  repo.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: options.model ?? "ROLLING_24H", cap: options.cap ?? "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  await repo.createManualCharge({
    tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: at(ENTRY),
  });

  const lines = (): Promise<readonly ProcessCharge[]> => repo.listCharges({ tenantId, processId });
  const patch = async (fields: Record<string, unknown>) => {
    const current = (await impound.findProcessById(tenantId, processId))!;
    impound.seedProcessForTests({ ...current, ...fields });
    return current.enteredAt;
  };
  const settle = (body: Record<string, unknown>) => service.settle(who, processId, { client_action_id: randomUUID(), ...body });
  const w = {
    tenantId,
    enter,
    lines,
    patch,
    context: () => repo.loadAccrualContext(tenantId, processId),
    /** O relógio anda e a varredura passa. Devolve quantas diárias nasceram. */
    goTo: async (local: string | Date): Promise<number> => {
      mock.timers.setTime((typeof local === "string" ? at(local) : local).getTime());
      return (await service.accrueProcess(tenantId, processId, new Date())).accrued;
    },
    clock: (local: string): void => mock.timers.setTime(at(local).getTime()),
    correct: async (local: string) => {
      const previous = await patch({ enteredAt: at(local) });
      await service.reconcileDailyAccrual(tenantId, processId, who.userId, new Date(), previous);
    },
    fee: (value: string) => service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: value }),
    waive: async (line: ProcessCharge) =>
      service.createManual(who, processId, {
        kind: "ADJUSTMENT", unit_amount: line.totalAmount, total_amount: `-${line.totalAmount}`, adjustment_of_charge_id: line.id, description: "Dispensa autorizada pela gerência",
      }),
    of: async (kind: ProcessCharge["kind"]) => (await lines()).filter((line) => line.kind === kind),
    pay: async (amount: string, extra: Record<string, unknown> = {}): Promise<string> => {
      const result = await settle({ amount, account_id: account.id, payment_method: "pix", ...extra });
      assert.equal(result.kind, "settlement");
      return result.kind === "settlement" ? result.receipt.settlementId : "";
    },
    zeroAct: async () => assert.equal((await settle({ amount: "0.00" })).kind, "reconciliation"),
    undo: (settlementId: string) => service.reverseSettlement(who, processId, settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada errada" }),
    due: async () => (await service.getSettlementPreview(who, processId)).amount,
    portal: async () => (await service.getPublicSummary(tenantId, processId)).totalDueCents,
    statement: (asOf: string) => service.getStatement(who, processId, new Date(), asOf),
    /** Dias com diária de valor, cada um uma vez só. */
    chargedDays: async () => {
      const all = await lines();
      const days = all.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, all) > 0).map((line) => line.refDate!);
      assert.equal(new Set(days).size, days.length, "nenhum dia em dobro");
      return days.sort();
    },
  };
  return w;
}

const december = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => `2026-12-${String(from + index).padStart(2, "0")}`);

test("quitou tudo: a diaria para no dia do pagamento", async () => {
  const w = await open();
  assert.equal(await w.goTo(PAID), 10);
  assert.equal(await w.due(), "700.00", "200 + 10 diárias");
  await w.pay("700.00");
  assert.equal(await w.goTo("2027-01-05T10:00"), 0, "14 dias depois não nasce diária");
  assert.deepEqual([await w.due(), await w.portal()], ["0.00", 0]);
  const guide = await w.statement("2027-02-05");
  assert.deepEqual([guide.balance, guide.projection?.total, guide.projection?.balance, guide.reconciliationPending], ["0.00", "0.00", "0.00", false], "nem na guia com data futura");
  assert.deepEqual(await w.chargedDays(), december(12, 21));
});

test("parte nao para; completar para; taxa nova nao religa", async () => {
  const w = await open();
  await w.goTo(PAID);
  await w.pay("200.00", { charge_ids: [(await w.of("REMOVAL"))[0]!.id] });
  assert.equal(await w.goTo("2026-12-25T10:00"), 3, "pagou uma parte: a conta corre");
  assert.equal(await w.due(), "650.00", "13 diárias");
  await w.pay("650.00", { charge_ids: (await w.of("DAILY")).map((line) => line.id) }); // escolher todas é quitar tudo
  assert.equal(await w.goTo("2026-12-30T10:00"), 0, "a segunda parte cobriu o resto");
  await w.fee("80.00");
  assert.equal(await w.due(), "80.00", "só a taxa");
  const fee = await w.pay("80.00");
  assert.equal(await w.goTo("2027-01-10T10:00"), 0, "a taxa nem religa nem empurra a parada");
  // O recibo da taxa veio depois da parada e não a sustenta.
  await w.undo(fee);
  assert.equal(await w.goTo("2027-01-12T10:00"), 0);
  assert.equal(await w.due(), "80.00");
});

test("dia que ja tinha vencido e nao estava lancado continua devido, so ele", async () => {
  const w = await open();
  assert.equal(await w.goTo("2026-12-22T08:30"), 9);
  w.clock("2026-12-22T09:30"); // o 10º dia venceu às 9h e a varredura ainda não passou
  await w.pay("650.00");
  assert.equal((await w.of("DAILY")).length, 10, "a diária vencida é lançada no próprio ato");
  assert.equal(await w.due(), "50.00");
  assert.equal(await w.goTo("2026-12-30T10:00"), 0, "nem a diária do ato se repete nem nasce outra depois");
  assert.equal(await w.due(), "50.00");
});

test("acerto de valor zero so para a conta se ja entrou dinheiro", async () => {
  for (const paid of [false, true]) {
    const w = await open();
    await w.goTo("2026-12-14T10:00"); // 2 diárias
    if (paid) await w.pay("200.00", { charge_ids: [(await w.of("REMOVAL"))[0]!.id] });
    for (const line of [...(paid ? [] : await w.of("REMOVAL")), ...(await w.of("DAILY"))]) await w.waive(line);
    await w.zeroAct();
    assert.equal(await w.goTo("2026-12-17T10:00"), paid ? 0 : 3, paid ? "pagou o reboque e o resto foi dispensado" : "ninguém pagou nada: a conta corre");
  }
});

// Quem pagou no sábado e registrou na segunda ainda está com o dono. Hoje vale o REGISTRO: os dias do meio seguem devidos.
test("pagamento informado com data para tras nao para a conta enquanto sobrar dia devido", async () => {
  const w = await open();
  await w.goTo(PAID);
  await w.pay("450.00", { occurred_at: "2026-12-17" }); // cobre 12 a 16
  assert.equal(await w.goTo("2026-12-23T10:00"), 6, "17 a 22 seguem devidos");
  assert.equal(await w.due(), "300.00");
  await w.pay("300.00");
  assert.equal(await w.goTo("2027-01-05T10:00"), 0, "completou: agora para");
});

test("reboque pago antes de o veiculo entrar nao isenta a estadia", async () => {
  const w = await open({ outside: true });
  await w.pay("200.00");
  w.clock("2026-12-13T09:00");
  await w.enter("2026-12-13T09:00");
  assert.equal(await w.goTo("2026-12-18T10:00"), 5);
});

test("quitacao desfeita: a diaria volta desde o dia do pagamento, uma vez so", async () => {
  const w = await open();
  await w.goTo(PAID);
  const first = await w.pay("700.00");
  await w.goTo("2026-12-26T10:00");
  await w.undo(first);
  assert.equal(await w.due(), "900.00", "200 + 14 diárias, no mesmo ato");
  assert.deepEqual(await w.chargedDays(), december(12, 25));
  assert.equal(await w.goTo("2026-12-26T11:00"), 0, "a varredura não repete dia");
  // quitar × estornar × quitar
  const second = await w.pay("900.00");
  assert.equal(await w.goTo("2027-01-05T10:00"), 0);
  await w.undo(second);
  assert.equal(await w.due(), "1400.00", "200 + 24 diárias");
  await w.pay("1400.00");
  assert.equal(await w.goTo("2027-02-05T10:00"), 0);
});

test("de dois recibos que quitaram tudo, desfazer qualquer um religa", async () => {
  for (const which of [0, 1]) {
    const w = await open();
    await w.goTo(PAID);
    const removal = await w.pay("200.00", { charge_ids: [(await w.of("REMOVAL"))[0]!.id] });
    const dailies = await w.pay("500.00");
    await w.goTo("2026-12-26T10:00");
    await w.undo([removal, dailies][which]!);
    assert.equal(await w.due(), which === 0 ? "400.00" : "700.00", "o recibo desfeito mais 4 dias");
  }
});

test("estorno recusado no meio deixa a parada como estava", async () => {
  const w = await open();
  await w.goTo(PAID);
  const paid = await w.pay("700.00");
  await w.goTo("2026-12-26T10:00");
  const { items } = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId: w.tenantId, includeDeleted: false, limit: 10, offset: 0 });
  const finance = { tenantId: w.tenantId, userId: randomUUID(), roles: ["finance"], permissions: [] };
  await grantOrganizationScope(finance.tenantId, finance.userId);
  await (await createDefaultFinancialEntryService()).reconcile(finance, items[0]!.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
  const before = JSON.stringify([await w.lines(), await w.context()]);
  await assert.rejects(w.undo(paid), (error: { reason?: string }) => error.reason === "entry_reconciled");
  assert.equal(JSON.stringify([await w.lines(), await w.context()]), before);
  assert.equal(await w.goTo("2027-01-05T10:00"), 0);
});

test("virada do dia em Sao Paulo: vale o dia do pagamento no patio", async () => {
  for (const [paidAt, amount, days] of [["2026-12-22T23:59", "750.00", 11], ["2026-12-23T00:01", "800.00", 12]] as const) {
    const w = await open({ model: "CALENDAR" });
    assert.equal(await w.goTo(paidAt), days, "a data da entrada e a do pagamento contam");
    await w.pay(amount);
    assert.equal(await w.goTo("2026-12-23T00:02"), 0);
    assert.equal(await w.goTo("2026-12-31T12:00"), 0);
    assert.equal(await w.due(), "0.00");
  }
});

test("quitado: entrada corrigida para mais cedo so acrescenta o comeco; para mais tarde nao acrescenta nada", async () => {
  const w = await open();
  await w.goTo(PAID);
  await w.pay("700.00");
  await w.goTo("2026-12-30T10:00");
  await w.correct("2026-12-10T09:00");
  assert.equal(await w.goTo("2026-12-31T10:00"), 0);
  assert.equal(await w.due(), "100.00", "10 e 11/12");
  assert.deepEqual(await w.chargedDays(), december(10, 21), "o fim continua parado");

  const later = await open();
  await later.goTo(PAID);
  await later.pay("700.00");
  await later.correct("2026-12-14T09:00");
  assert.equal(await later.goTo("2026-12-31T10:00"), 0);
  assert.equal(await later.due(), "0.00");
});

test("quitado com a liberacao aberta: revogada, a diaria nao volta", async () => {
  const w = await open({ model: "CALENDAR" });
  await w.goTo(PAID); // 11 datas
  await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: new Date() });
  w.clock("2026-12-23T10:00");
  await w.pay("750.00");
  assert.deepEqual((await w.context())?.dailyPaidStopAt, at(PAID), "a parada é a do congelamento");
  await w.patch({ status: "ACTIVE_CUSTODY", frozenAt: undefined });
  assert.equal(await w.goTo("2027-01-05T10:00"), 0);
  assert.equal(await w.due(), "0.00");
});

test("a trava da abertura retroativa da liberacao nao olha a parada", async () => {
  const w = await open();
  await w.goTo("2026-12-26T10:00");
  const context = (await w.context())!;
  const state = computeReleaseChargeState({ ...context, dailyPaidStopAt: at(PAID) }, await w.lines(), new Date());
  assert.deepEqual([state.nDueNow, state.nAccrueAtFreeze], [14, 10], "14 dias corridos, 10 cobráveis");
});

test("quitado: teto de 180 e de 30 nos tres modelos", async () => {
  const daysAfterEntry = (days: number): Date => new Date(at(ENTRY).getTime() + days * DAY + 3_600_000);
  for (const model of ["ROLLING_24H", "CALENDAR", "DATE_BASED"] as const) {
    for (const [cap, limit] of [[undefined, 180], ["THIRTY_DAYS_LEGACY", 30]] as const) {
      // Pago antes do teto, no dia dele e depois: o estorno 20 dias além do teto dá o teto, nunca mais.
      for (const paidOn of [limit - 10, limit, limit + 5]) {
        const label = `${model}, teto ${limit}, pago no dia ${paidOn}`;
        const w = await open({ model, cap });
        await w.goTo(daysAfterEntry(paidOn));
        const daily = Math.min(limit, paidOn + (model === "CALENDAR" ? 1 : 0)); // no calendário o dia da entrada conta
        const total = `${200 + daily * 50}.00`;
        assert.equal(await w.due(), total, label);
        const paid = await w.pay(total);
        assert.equal(await w.goTo(daysAfterEntry(limit + 20)), 0, label);
        await w.undo(paid);
        assert.equal(await w.due(), `${200 + limit * 50}.00`, `${label}, estornado`);
        assert.equal((await w.chargedDays()).length, limit, label);
      }
    }
  }
});
