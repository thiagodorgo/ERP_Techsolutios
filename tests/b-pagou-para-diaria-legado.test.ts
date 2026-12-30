// B-PAGOU-PARA-DIARIA (F2) — quem já pagou tudo no sistema antigo para de gerar diária. Diária de R$ 50,00, entrada em
// 10/06 às 14:30, conferência em 20/06 às 15:00, no fuso do pátio. Os dias esperados foram contados à mão no calendário.
// Registro, prévia, isolamento e varredura no PostgreSQL estão na suíte -db irmã.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { endOfLocalDay } from "../src/modules/charging/charge.accrual.js";
import { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { dailyNetCents, openNonDailyCents } from "../src/modules/charging/charge.repository.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

const at = (local: string): Date => new Date(`${local}:00-03:00`);
const ENTRY = "2026-06-10T14:30";
const NOW = "2026-06-20T15:00"; // 10 voltas de 24 horas depois da entrada
const LATER = "2026-08-19T15:00"; // 60 dias depois

type Model = "ROLLING_24H" | "CALENDAR" | "DATE_BASED";
type Conference = {
  readonly through?: string | null;
  readonly paidOn?: string | null;
  readonly status?: "confirmed" | "divergent" | "pending";
  readonly otherCharges?: "none" | "posted" | null;
  readonly checkedAt?: Date;
};

afterEach(() => mock.timers.reset());

async function open(options: { readonly model?: Model; readonly timezone?: string; readonly removal?: string } = {}) {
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
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(ENTRY), actorId: undefined },
    });
  }
  repo.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: options.model ?? "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  if (options.timezone) repo.setTimezoneForTests(tenantId, processId, options.timezone);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  await setProcessYardAccount(tenantId, processId, account.id);
  const removal = options.removal
    ? await repo.createManualCharge({
        tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: options.removal, totalAmount: options.removal, currency: "BRL", occurredAt: at(ENTRY),
      })
    : undefined;

  return {
    removalId: removal?.id,
    context: async () => (await repo.loadAccrualContext(tenantId, processId))!,
    conference: (check: Conference = {}): void => {
      const { through = "2026-06-14", paidOn = "2026-06-14", status = "confirmed", otherCharges = "none", checkedAt = at(NOW) } = check;
      const latest = status === "pending" ? null : {
        status, checkedAt, recordedAt: checkedAt, otherCharges, legacyBilledThrough: through ? new Date(`${through}T00:00:00.000Z`) : null,
      };
      repo.setLegacyConferenceForTests(tenantId, processId, { legacyMapped: true, latest, paidOn });
    },
    /** O relógio anda e a varredura passa. Devolve quantas diárias nasceram e quantas falharam. */
    goTo: async (local: string): Promise<[number, number]> => {
      mock.timers.setTime(at(local).getTime());
      const { accrued, errors } = await service.accrueProcess(tenantId, processId, new Date());
      return [accrued, errors];
    },
    clock: (local: string): void => mock.timers.setTime(at(local).getTime()),
    fee: (value: string) => service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: value }),
    pay: async (amount: string, extra: Record<string, unknown> = {}): Promise<string> => {
      const result = await service.settle(who, processId, { client_action_id: randomUUID(), amount, account_id: account.id, payment_method: "pix", ...extra });
      assert.equal(result.kind, "settlement");
      return result.kind === "settlement" ? result.receipt.settlementId : "";
    },
    undo: (settlementId: string) => service.reverseSettlement(who, processId, settlementId, { client_action_id: randomUUID(), reason: "Quitação lançada errada" }),
    due: async () => (await service.getSettlementPreview(who, processId)).amount,
    statement: (asOf: string) => service.getStatement(who, processId, new Date(), asOf),
    /** Dias com diária de valor, cada um uma vez só. */
    chargedDays: async () => {
      const lines = await repo.listCharges({ tenantId, processId });
      const days = lines.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, lines) > 0).map((line) => line.refDate!);
      assert.equal(new Set(days).size, days.length, "nenhum dia em dobro");
      return days.sort();
    },
  };
}

const june = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => `2026-06-${String(from + index).padStart(2, "0")}`);

test("T-01 pagou no antigo: zero diária hoje e daqui a 60 dias nos três modelos", async () => {
  for (const model of ["ROLLING_24H", "CALENDAR", "DATE_BASED"] as const) {
    const w = await open({ model });
    w.conference();
    assert.deepEqual(await w.goTo(NOW), [0, 0], `${model}: hoje`);
    const guide = await w.statement("2026-07-20");
    assert.deepEqual([guide.balance, guide.projection?.balance], ["0.00", "0.00"], `${model}: nem na guia com data futura`);
    assert.deepEqual(await w.goTo(LATER), [0, 0], `${model}: 60 dias depois`);
    assert.deepEqual([await w.due(), await w.chargedDays()], ["0.00", []], model);
  }
});

test("T-02 a parada é o maior dia entre a última cobrança e o pagamento", async () => {
  for (const [paidOn, stopDay] of [["2026-06-17", "2026-06-17"], ["2026-06-12", "2026-06-14"], ["2026-06-14", "2026-06-14"]] as const) {
    const w = await open();
    w.conference({ paidOn });
    assert.deepEqual(await w.goTo(NOW), [0, 0], `pago em ${paidOn}: nem os dias entre os dois são cobrados`);
    const context = await w.context();
    assert.deepEqual([context.legacyBilledThrough, context.legacyPaidStopAt], [stopDay, endOfLocalDay(stopDay, "America/Sao_Paulo")], paidOn);
  }
});

test("T-03 sem data, com outra cobrança ou sem conferido, tudo como hoje", async () => {
  const positive = await open();
  positive.conference();
  assert.deepEqual([await positive.goTo(NOW), await positive.chargedDays()], [[0, 0], []], "as cinco condições: para");

  // Uma condição a menos por vez: as diárias são as de sempre, desde o dia seguinte ao último cobrado.
  const running: ReadonlyArray<readonly [string, Conference]> = [
    ["sem data de pagamento", { paidOn: null }],
    ["data vazia do banco antigo", { paidOn: "0000-00-00" }],
    ["há outra cobrança do antigo em aberto", { otherCharges: "posted" }],
    ["dia que não existe", { paidOn: "2026-06-31" }],
    ["pagamento depois da conferência", { paidOn: "2026-06-21" }],
  ];
  for (const [label, check] of running) {
    const w = await open();
    w.conference(check);
    assert.deepEqual([await w.goTo(NOW), await w.chargedDays()], [[5, 0], june(15, 19)], label);
    const { legacyHold, legacyBilledThrough, legacyPaidStopAt } = await w.context();
    assert.deepEqual([legacyHold, legacyBilledThrough, legacyPaidStopAt], [false, "2026-06-14", undefined], label);
  }

  const nothing = await open();
  nothing.conference({ through: null });
  assert.deepEqual([await nothing.goTo(NOW), await nothing.chargedDays()], [[10, 0], june(10, 19)], "o antigo não cobrou nada");

  const owing = await open();
  await owing.fee("150.00");
  owing.conference();
  assert.deepEqual([await owing.goTo(NOW), await owing.due()], [[5, 0], "400.00"], "deve no ERP: 150 e 5 diárias");

  // Sem "conferido" com resposta a conta continua parada à espera da conferência, sem dia de parada.
  for (const [label, check] of [["pendente", { status: "pending" }], ["divergente", { status: "divergent" }], ["sem resposta", { otherCharges: null }]] as const) {
    const w = await open();
    w.conference(check);
    const { legacyHold, legacyBilledThrough, legacyPaidStopAt } = await w.context();
    assert.deepEqual([legacyHold, legacyBilledThrough, legacyPaidStopAt], [true, null, undefined], label);
    assert.deepEqual([await w.goTo(NOW), await w.chargedDays()], [[0, 1], []], label);
  }
});

test("T-04 a parada termina à meia-noite do fuso do pátio", async () => {
  for (const [timezone, end] of [["America/Sao_Paulo", "2026-06-15T02:59:59.999Z"], ["America/Manaus", "2026-06-15T03:59:59.999Z"]] as const) {
    const w = await open({ timezone });
    w.conference();
    assert.equal((await w.context()).legacyPaidStopAt?.toISOString(), end, timezone);
  }
  // Conferência às 00:30 de São Paulo, 23:30 do dia anterior em Manaus: o pagamento "de hoje" só já aconteceu em São Paulo.
  for (const [timezone, stopped] of [["America/Sao_Paulo", true], ["America/Manaus", false]] as const) {
    const w = await open({ timezone });
    w.conference({ paidOn: "2026-06-20", checkedAt: at("2026-06-20T00:30") });
    assert.equal((await w.context()).legacyPaidStopAt !== undefined, stopped, timezone);
  }
});

test("T-05 estorno da quitação do ERP não religa a diária do antigo", async () => {
  const w = await open();
  w.conference();
  assert.deepEqual(await w.goTo("2026-06-21T10:00"), [0, 0]);
  await w.fee("80.00"); // taxa nova, depois da conferência: é devida, e não religa a conta
  assert.deepEqual([await w.goTo("2026-06-25T10:00"), await w.due()], [[0, 0], "80.00"]);
  const receipt = await w.pay("80.00");
  assert.ok((await w.context()).dailyPaidStopAt, "a quitação no ERP grava a parada dela");
  assert.deepEqual(await w.goTo("2026-07-05T10:00"), [0, 0]);
  await w.undo(receipt);
  const context = await w.context();
  assert.deepEqual([context.dailyPaidStopAt, context.legacyPaidStopAt], [undefined, endOfLocalDay("2026-06-14", "America/Sao_Paulo")], "só a do ERP cai");
  assert.deepEqual([await w.goTo(LATER), await w.due(), await w.chargedDays()], [[0, 0], "80.00", []]);
});

test("T-06 quitação registrada depois da conferência com data anterior não confirma a parada", () => {
  const checkedAt = at(NOW);
  const recordedAt = at(NOW);
  const removal = (updatedAt: Date, settledAt?: Date) => ({
    id: "r1", kind: "REMOVAL", totalAmount: 150, createdAt: at(ENTRY), updatedAt, settledAt,
  }) as unknown as ProcessCharge;
  // aberta na conferência; dias depois alguém registra o Pix dizendo que caiu na véspera dela
  assert.equal(openNonDailyCents([removal(at("2026-06-25T10:00"), at("2026-06-19T10:00"))], { checkedAt, recordedAt }), 15_000);
  // o mesmo pagamento registrado antes da conferência conta como pago
  assert.equal(openNonDailyCents([removal(at("2026-06-19T10:00"), at("2026-06-19T10:00"))], { checkedAt, recordedAt }), 0);
  assert.equal(openNonDailyCents([removal(at(ENTRY))], { checkedAt, recordedAt }), 15_000);
});

// P-1223-A1 — o T-06 acima prova a função pura; aqui o FLUXO inteiro pela API (charging:settle): a parada do antigo
// olha a HORA DO REGISTRO (updatedAt), nunca a data informada (settledAt). Sem isso, quitar o reboque em 25/06
// dizendo que pagou em 19/06 (véspera da conferência de 20/06) confirma a parada em 14/06 sozinha: o coberto no
// antigo avança, as 7 diárias já lançadas viram sobre-acumuladas (devido 0.00) e a conta morre com o veículo no pátio.
test("T-07 quitação registrada depois da conferência com data anterior não liga a parada nem zera diária lançada", async () => {
  const w = await open({ removal: "150.00" });
  w.conference({ through: "2026-06-12", paidOn: "2026-06-14" });
  assert.deepEqual(await w.goTo(NOW), [7, 0], "diárias de 13 a 19/06 lançadas");
  assert.equal(await w.due(), "500.00", "reboque 150 + 7 diárias de 50");
  // cinco dias depois, pela API, quita SÓ o reboque dizendo que o pagamento caiu na véspera da conferência
  w.clock("2026-06-25T10:00");
  await w.pay("150.00", { charge_ids: [w.removalId], occurred_at: "2026-06-19" });
  const ctx = await w.context();
  assert.deepEqual(
    [ctx.legacyPaidStopAt, ctx.legacyBilledThrough],
    [undefined, "2026-06-12"],
    "a parada não liga: o reboque só foi registrado DEPOIS da conferência",
  );
  assert.deepEqual(await w.chargedDays(), june(13, 19), "as diárias já lançadas não são zeradas");
  assert.equal(await w.due(), "350.00", "as 7 diárias seguem devidas");
  // e a conta segue correndo: a varredura lança 20 a 23/06 no mesmo dia do registro
  assert.deepEqual(await w.goTo("2026-06-25T11:00"), [4, 0]);
  assert.equal(await w.due(), "550.00");
});
