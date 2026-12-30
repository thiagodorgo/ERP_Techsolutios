// B-LEG-M03-08a — ESTORNO da quitação de balcão (fluxo 023), em memória: contrato do ato, permissão (T-06) e as contas
// centavo a centavo. A autoridade de transação, corrida, recorte de pátio e RLS é a suíte -db irmã.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { mock } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { deriveCompetencia } from "../src/config/business-time.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { setChargeScopeHooksForTests } from "../src/modules/charging/charge.process-access.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext, ManualSettlementResult } from "../src/modules/charging/charge.types.js";
import { M03_FLOW_CONTRACTS } from "../src/modules/charging/m03-access.contract.js";
import { ROLE_PERMISSIONS, resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createDefaultFinancialEntryService,
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
} from "../src/modules/financial-entries/financial-entry.service.js";
import {
  getMemoryFinancialPeriodCloseRepositoryForTests,
  getMemoryFinancialTitleRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryFiscalDocumentRepositoryForTests } from "../src/modules/fiscal/fiscal-document.service.js";
import { getMemoryImpoundRepositoryForTests, ImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REASON = "Quitação lançada no veículo errado";

type World = { tenantId: string; who: ChargeActorContext; processId: string; accountId: string; service: ReturnType<typeof createMemoryChargeService> };

function actor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
}

async function world(enteredAt = new Date(Date.now() - HOUR)): Promise<World> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: enteredAt,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await placeProcessInTenantYard(tenantId, process.id);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: "Caixa do balcão",
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setTenantYardAccountIfEmpty(tenantId, account.id);
  return { tenantId, who: actor(tenantId), processId: process.id, accountId: account.id, service: createMemoryChargeService() };
}

async function addCharge(w: World, amount: string) {
  return w.service.createManual(w.who, w.processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
}

async function addDailies(w: World, enteredAt: Date, from: number, to: number, amount = "50.00"): Promise<void> {
  for (let seq = from; seq <= to; seq += 1) {
    await getMemoryChargeRepositoryForTests().accrueDailyCharge({
      tenantId: w.tenantId,
      processId: w.processId,
      periodSeq: seq,
      refDate: new Date(enteredAt.getTime() + (seq - 1) * DAY).toISOString().slice(0, 10),
      unitAmount: amount,
      currency: "BRL",
      // O instante da varredura que a lançou: 1h depois de completar as 24 horas (o motor recusa diária ainda não devida).
      occurredAt: new Date(enteredAt.getTime() + seq * DAY + HOUR),
    } as never);
  }
}

async function pay(w: World, amount: string, extra: Record<string, unknown> = {}) {
  const body = { account_id: w.accountId, payment_method: "cash", amount, client_action_id: randomUUID(), ...extra };
  const result: ManualSettlementResult = await w.service.settle(w.who, w.processId, body);
  assert.equal(result.kind, "settlement");
  if (result.kind !== "settlement") throw new Error("esperado recibo");
  return { receipt: result.receipt, body };
}

const undo = (w: World, settlementId: string, body: Record<string, unknown> = { client_action_id: randomUUID(), reason: REASON }, who = w.who) =>
  w.service.reverseSettlement(who, w.processId, settlementId, body);

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const known = error as { statusCode?: number; reason?: string };
    return known.reason ? `${known.statusCode} ${known.reason}` : String(error);
  }
  return "<aceito>";
}

/** Tudo o que o estorno pode mexer, para provar que uma recusa não gravou nada. */
async function picture(w: World) {
  const entries = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId: w.tenantId, includeDeleted: true, limit: 100, offset: 0 });
  const titles = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId: w.tenantId, includeDeleted: true, limit: 100, offset: 0 });
  const events = await getMemoryImpoundRepositoryForTests().listEvents(w.tenantId, w.processId);
  return JSON.parse(JSON.stringify({ entries, titles, events, charges: await w.service.list(w.who, w.processId) })) as {
    entries: { items: Array<{ direction: string; amount: number; reversalOf?: string; titleId?: string }> };
    titles: { items: Array<{ id: string; amount: number; paidAmount: number; status: string }> };
    events: Array<{ type: string; payload: Record<string, unknown> }>;
    charges: Array<{ id: string; settledAt?: string }>;
  };
}

/** Saldo do caixa em centavos inteiros: entradas menos saídas. */
const cash = (state: Awaited<ReturnType<typeof picture>>) =>
  state.entries.items.reduce((sum, item) => sum + (item.direction === "in" ? 1 : -1) * Math.round(item.amount * 100), 0);

const due = async (w: World) => (await w.service.getPublicSummary(w.tenantId, w.processId)).totalDueCents;

test("estorno: caixa, título e débitos reabertos batem centavo a centavo", async () => {
  const w = await world();
  await addCharge(w, "100.01");
  await addCharge(w, "49.98");
  const dueBefore = await due(w);
  assert.equal(dueBefore, 14_999);
  const { receipt } = await pay(w, "149.99");
  assert.equal(await due(w), 0);
  assert.equal(cash(await picture(w)), 14_999);
  const frozenReceipt = structuredClone(receipt);

  const result = await undo(w, receipt.settlementId);

  assert.equal(result.replayed, false);
  assert.equal(result.reversal.reopenedChargeCount, 2);
  assert.equal(result.amount, "149.99");
  const after = await picture(w);
  assert.equal(cash(after), 0, "o dinheiro saiu do caixa");
  assert.equal(after.entries.items.length, 2);
  const counter = after.entries.items.find((item) => item.reversalOf === receipt.entryId);
  assert.deepEqual([counter?.direction, counter?.amount, counter?.titleId ?? null], ["out", 149.99, null]);
  assert.deepEqual(
    after.titles.items.map((title) => [title.id, title.amount, title.paidAmount, title.status]),
    [[receipt.titleId, 149.99, 0, "cancelled"]],
    "o título não fica em aberto cobrando a dívida de novo",
  );
  assert.equal(await due(w), dueBefore, "o devido é o de antes da quitação");
  assert.ok(after.charges.every((charge) => charge.settledAt === undefined));
  assert.equal((await w.service.getReleaseChargeState(w.tenantId, w.processId))?.debtsSettled, false, "a saída volta a exigir a quitação");
  // Trilha: 1 evento, só referências e contagem.
  const event = after.events.find((item) => item.type === "SETTLEMENT_REVERSAL");
  assert.deepEqual(event?.payload, {
    event: "SETTLEMENT_REVERSAL",
    settlementId: receipt.settlementId,
    chargeIds: [...receipt.chargeIds].sort(),
    reopenedCount: 2,
  });
  // O recibo não muda; o detalhe ganha a marca com autor, hora e motivo.
  const detail = await w.service.getSettlementReceiptDetail(w.who, w.processId, receipt.settlementId);
  assert.deepEqual(detail.receipt, frozenReceipt, "recibo original intacto");
  assert.equal(detail.reversal?.reason, REASON);
  assert.equal(detail.reversal?.actorUserId, w.who.userId);
  const [listed] = await w.service.listSettlementReceipts(w.who, w.processId);
  assert.equal(listed?.reversedAt?.getTime(), detail.reversal?.occurredAt.getTime(), "a lista marca o recibo estornado");
});

test("estorno: quitação parcial reabre só o que ela pagou", async () => {
  const w = await world();
  const first = await addCharge(w, "150.00");
  const second = await addCharge(w, "40.00");
  const { receipt } = await pay(w, "150.00", { charge_ids: [first.id] });
  await pay(w, "40.00", { charge_ids: [second.id] });
  await undo(w, receipt.settlementId);
  const state = await picture(w);
  assert.equal(state.charges.find((charge) => charge.id === first.id)?.settledAt, undefined);
  assert.ok(state.charges.find((charge) => charge.id === second.id)?.settledAt, "o outro ato segue quitado");
  assert.equal(await due(w), 15_000);
  assert.equal(cash(state), 4_000);
});

test("estorno: quitar de novo cobra também os dias que correram", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-10T12:00:00.000Z") });
  try {
    const enteredAt = new Date(Date.now() - 10.5 * DAY);
    const w = await world(enteredAt);
    await addCharge(w, "200.00");
    await addDailies(w, enteredAt, 1, 10);
    assert.equal(await due(w), 70_000);
    const first = await pay(w, "700.00");
    // Dois dias correm com a quitação errada em pé: nenhuma diária é lançada (B-PAGOU-PARA-DIARIA). Desfeita, os dois
    // voltam a ser devidos desde o dia do pagamento.
    mock.timers.setTime(Date.now() + 2 * DAY);
    assert.equal(await reasonOf(() => addDailies(w, enteredAt, 11, 12)), "409 daily_not_due_under_lock");
    await undo(w, first.receipt.settlementId);
    await addDailies(w, enteredAt, 11, 12);
    assert.equal(await due(w), 80_000, "R$ 200,00 + 12 diárias de R$ 50,00");
    // O pedido antigo, repetido, não pode responder "quitado".
    assert.equal(await reasonOf(() => w.service.settle(w.who, w.processId, first.body)), "409 settlement_reversed");
    assert.equal(await reasonOf(() => pay(w, "700.00")), "409 amount_mismatch", "o valor velho não serve mais");
    const second = await pay(w, "800.00");
    assert.notEqual(second.receipt.titleId, first.receipt.titleId);
    assert.notEqual(second.receipt.settlementId, first.receipt.settlementId);
    assert.equal(second.receipt.estornoCount, 0, "nenhuma diária se perdeu no caminho");
    assert.equal(await due(w), 0);
    assert.equal(cash(await picture(w)), 80_000, "700 entrou, 700 saiu, 800 entrou");
  } finally {
    mock.timers.reset();
  }
});

test("estorno: diária além do teto, zerada pela quitação, reabre junto", async () => {
  const enteredAt = new Date(Date.now() - 2.5 * DAY);
  const w = await world(enteredAt);
  await addDailies(w, enteredAt, 1, 3); // 2 devidas hoje; a 3ª está além
  const { receipt } = await pay(w, "100.00");
  assert.equal(receipt.estornoCount, 1);
  assert.equal(receipt.chargeIds.length, 3);
  assert.equal(receipt.lines.length, 2, "a zerada não é linha do recibo, mas foi marcada");
  const result = await undo(w, receipt.settlementId);
  assert.equal(result.reversal.reopenedChargeCount, 3);
  assert.equal(await due(w), 10_000);
});

test("estorno: diária dispensada por pessoa continua dispensada", async () => {
  const enteredAt = new Date(Date.now() - 2.5 * DAY);
  const w = await world(enteredAt);
  await addDailies(w, enteredAt, 1, 2);
  const daily = (await w.service.list(w.who, w.processId)).find((line) => line.periodSeq === 1)!;
  await w.service.createManual(w.who, w.processId, {
    kind: "ADJUSTMENT", quantity: "1", unit_amount: "50.00", total_amount: "-50.00", adjustment_of_charge_id: daily.id, description: "Dispensa autorizada",
  });
  const { receipt } = await pay(w, "50.00");
  assert.equal(receipt.estornoCount, 0);
  await undo(w, receipt.settlementId);
  assert.equal(await due(w), 5_000, "a dispensa vale: só a outra diária volta a ser devida");
});

test("estorno: repetir devolve o mesmo; chave com outro pedido e segundo estorno recusam", async () => {
  const w = await world();
  await addCharge(w, "150.00");
  const { receipt } = await pay(w, "150.00");
  const body = { client_action_id: randomUUID(), reason: REASON };
  const first = await undo(w, receipt.settlementId, body);
  const after = await picture(w);
  // A repetição responde mesmo com o veículo já fora e o mês fechado: nada novo é gravado.
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(w.tenantId, deriveCompetencia(new Date()), "closed");
  const again = await undo(w, receipt.settlementId, body);
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(w.tenantId, deriveCompetencia(new Date()), "reopened");
  assert.equal(again.replayed, true);
  assert.equal(again.reversal.id, first.reversal.id);
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId, { ...body, reason: "Outro motivo" })), "409 duplicate_action");
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "409 settlement_already_reversed");
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId, body, actor(w.tenantId))), "409 settlement_already_reversed", "outro ator, mesma chave");
  assert.deepEqual(await picture(w), after, "nenhuma das tentativas gravou");
  // Simultâneos: um só vence.
  const second = await pay(w, "150.00");
  const race = await Promise.all([undo(w, second.receipt.settlementId), undo(w, second.receipt.settlementId)].map((run) => reasonOf(() => run)));
  assert.deepEqual(race.sort(), ["409 settlement_already_reversed", "<aceito>"]);
  assert.equal(cash(await picture(w)), 0);
});

test("estorno: mês fechado (o de hoje ou o do recebimento), conciliação e nota viva recusam sem gravar", async () => {
  const enteredAt = new Date(Date.now() - 40 * DAY);
  const w = await world(enteredAt);
  await addCharge(w, "150.00");
  const paidAt = new Date(Date.now() - 35 * DAY); // sempre outro mês
  const { receipt } = await pay(w, "150.00", { occurred_at: paidAt.toISOString(), payment_method: "pix" });
  const closes = getMemoryFinancialPeriodCloseRepositoryForTests();
  const before = await picture(w);
  for (const month of [deriveCompetencia(new Date()), deriveCompetencia(paidAt)]) {
    closes.setPeriodStatus(w.tenantId, month, "closed");
    assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "422 period_closed", month);
    closes.setPeriodStatus(w.tenantId, month, "reopened");
  }

  const entries = await createDefaultFinancialEntryService();
  const finance = { ...w.who, roles: ["finance"], permissions: ["financial_entries:unreconcile"] };
  await grantOrganizationScope(finance.tenantId, finance.userId);
  const conciliated = await entries.reconcile(finance, receipt.entryId, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null });
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "422 entry_reconciled");
  await entries.reconcile(finance, receipt.entryId, {
    reconciled: false,
    expected_reconciled: true,
    expected_reconciled_at: conciliated.reconciledAt?.toISOString(),
  });

  const fiscal = getMemoryFiscalDocumentRepositoryForTests();
  const listing = mock.method(fiscal, "listByProcessIds", async () => [{ status: "CONFIRMED" }] as never);
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "422 fiscal_rito_required");
  listing.mock.restore();

  const now = await picture(w);
  assert.deepEqual([now.charges, now.titles, now.events], [before.charges, before.titles, before.events]);
  assert.equal(cash(now), 15_000);
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "<aceito>", "sem os impedimentos, o mesmo estorno passa");
});

test("estorno: só com o veículo no pátio — cada situação do processo, uma a uma", async () => {
  const allowed = new Set(["RECEPTION", "ACTIVE_CUSTODY", "JUDICIAL_HOLD", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]);
  const financialOnly = new Set(["AUCTIONED", "AUCTION_CLOSED", "CLOSED"]);
  const { IMPOUND_TRANSITIONS } = await import("../src/modules/impound/impound.transitions.js");
  const statuses = Object.keys(IMPOUND_TRANSITIONS);
  assert.equal(statuses.length, 17, "situação nova exige decidir se o estorno vale nela");
  for (const status of statuses) {
    const w = await world();
    await addCharge(w, "150.00");
    const { receipt } = await pay(w, "150.00");
    const impound = getMemoryImpoundRepositoryForTests();
    const original = impound.findProcessById.bind(impound);
    const patched = mock.method(impound, "findProcessById", async (tenantId: string, id: string) => {
      const process = await original(tenantId, id);
      return process ? { ...process, status: status as typeof process.status } : process;
    });
    const before = await picture(w);
    const outcome = await reasonOf(() => undo(w, receipt.settlementId));
    const after = await picture(w);
    patched.mock.restore();
    assert.equal(outcome, allowed.has(status) || financialOnly.has(status) ? "<aceito>" : "409 reversal_not_allowed", status);
    if (!allowed.has(status) && !financialOnly.has(status)) assert.deepEqual(after, before, `${status} não grava`);
    if (financialOnly.has(status)) assert.deepEqual(after.charges, before.charges, `${status} não reabre cobranças`);
  }
});

test("estorno: título mexido pelo Financeiro recusa e volta tudo", async () => {
  const titles = () => getMemoryFinancialTitleRepositoryForTests();
  const changes: ReadonlyArray<readonly [string, (w: World, titleId: string, entryId: string) => Promise<unknown>]> = [
    ["só o valor aumentou", (w, id) => titles().update({ tenantId: w.tenantId, financialTitleId: id, amount: 200 } as never)],
    ["aumentou e recebeu outro pagamento", async (w, id) => {
      await titles().update({ tenantId: w.tenantId, financialTitleId: id, amount: 200 } as never);
      // Situação "em parte" escrita direto no dublê: o título subiu depois de pago.
      await mutateTitle(w, id, { status: "partially_paid" });
      await titles().applyPaymentGuarded({ tenantId: w.tenantId, financialTitleId: id, amount: 10 });
    }],
    ["o recebimento já foi estornado no Financeiro", async (w, _id, entryId) => {
      const entry = (await getMemoryFinancialEntryRepositoryForTests().findById(w.tenantId, entryId))!;
      await getMemoryFinancialEntryRepositoryForTests().create({
        tenantId: w.tenantId, accountId: entry.accountId, direction: "out", amount: entry.amount, currency: entry.currency,
        paymentMethod: entry.paymentMethod, occurredAt: new Date(), competencia: entry.competencia, reversalOf: entry.id,
      } as never);
    }],
  ];
  for (const [label, change] of changes) {
    const w = await world();
    await addCharge(w, "150.00");
    const { receipt } = await pay(w, "150.00");
    await change(w, receipt.titleId, receipt.entryId);
    const before = await picture(w);
    assert.equal(await reasonOf(() => undo(w, receipt.settlementId)), "409 settlement_title_changed", label);
    assert.deepEqual(await picture(w), before, `${label}: nada gravado`);
  }
});

async function mutateTitle(w: World, titleId: string, patch: Record<string, unknown>): Promise<void> {
  const repository = getMemoryFinancialTitleRepositoryForTests();
  const rows = repository.snapshotTenantForUow(w.tenantId).map((row) => (row.id === titleId ? { ...row, ...patch } : row));
  repository.restoreTenantForUow(w.tenantId, rows as never);
}

test("estorno: corpo fechado e recibo de outro processo ou inexistente", async () => {
  const w = await world();
  await addCharge(w, "150.00");
  const { receipt } = await pay(w, "150.00");
  const before = await picture(w);
  const key = randomUUID();
  const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
    [{}, "400 required_field"],
    [{ client_action_id: key }, "400 required_field"],
    [{ client_action_id: key, reason: "   " }, "400 required_field"],
    [{ client_action_id: key, reason: "ab" }, "400 field_too_short"],
    [{ client_action_id: key, reason: "😀a" }, "400 field_too_short"],
    [{ client_action_id: key, reason: "a".repeat(501) }, "400 field_too_long"],
    [{ client_action_id: "k".repeat(121), reason: REASON }, "400 field_too_long"],
    [{ client_action_id: key, reason: `abc\u0000def` }, "400 invalid_field"],
    [{ client_action_id: key, reason: REASON, amount: "1.00" }, "400 unknown_field"],
    [{ clientActionId: key, reason: REASON }, "400 unknown_field"],
  ];
  for (const [body, expected] of cases) assert.equal(await reasonOf(() => undo(w, receipt.settlementId, body)), expected, JSON.stringify(body).slice(0, 60));
  assert.equal(await reasonOf(() => undo(w, randomUUID())), "404 settlement_not_found");
  assert.equal(
    await reasonOf(() => w.service.reverseSettlement(w.who, randomUUID(), receipt.settlementId, { client_action_id: key, reason: REASON })),
    "404 settlement_not_found",
  );
  assert.equal(await reasonOf(() => undo(w, receipt.settlementId, undefined, actor(randomUUID()))), "404 settlement_not_found", "outra organização");
  assert.deepEqual(await picture(w), before);
});

// ── o Financeiro não desfaz nenhum dos dois lançamentos do estorno ───────────────────────────────────────────────

test("estorno: o Financeiro não exclui nem estorna o recebimento desfeito nem o contra-lançamento", async () => {
  const w = await world();
  await addCharge(w, "150.00");
  const { receipt } = await pay(w, "150.00");
  const { reversal } = await undo(w, receipt.settlementId);
  const entries = await createDefaultFinancialEntryService();
  const finance = { tenantId: w.tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [...ROLE_PERMISSIONS.tenant_admin] };
  await grantOrganizationScope(finance.tenantId, finance.userId);
  const before = await picture(w);
  for (const [label, act, expected] of [
    ["excluir o contra-lançamento", () => entries.delete(finance, reversal.counterEntryId), /^422 reversal_pair_immutable$/],
    ["estornar o contra-lançamento", () => entries.reverse(finance, reversal.counterEntryId), /^422 reversal_pair_immutable$/],
    ["excluir o recebimento desfeito", () => entries.delete(finance, receipt.entryId), /^422 reversal_pair_immutable$/],
    // Com o B-GRV-ESTORNO-QUITACAO (#1084) na base, a porta fecha antes, com o motivo da quitação do pátio.
    ["estornar o recebimento desfeito", () => entries.reverse(finance, receipt.entryId), /^(409 already_reversed|422 yard_settlement_entry_immutable)$/],
  ] as const) {
    assert.match(await reasonOf(act), expected, label);
    assert.deepEqual(await picture(w), before, `${label}: nada mudou`);
  }
});

// ── T-06 — quem pode ─────────────────────────────────────────────────────────────────────────────────────────────

const KEY = "charging:reverse_settlement";
const SCREEN = "screen:impound_settlement";

async function resolvePersistent(roles: readonly string[], allow: readonly string[] = [], extra: readonly string[] = []): Promise<readonly string[]> {
  const past = new Date(Date.now() - 60_000);
  const service = new PersistentAuthorizationService(
    { async listByUserForTenant() { return roles.map((key) => ({ role: { id: `role-${key}`, key } })) as never; } },
    {
      async listPermissionsByRoleId(roleId: string) {
        const key = roleId.replace(/^role-/, "") as Role;
        return [...ROLE_PERMISSIONS[key], ...extra].map((permission) => ({ permission: { key: permission } })) as never;
      },
    },
    { async findStatusForTenant() { return { status: "active" }; } },
    {
      async listByUserForTenant() {
        return allow.map((key) => ({ effect: "allow", starts_at: past, expires_at: null, revoked_at: null, permission: { key } })) as never;
      },
    },
  );
  return (await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() })).permissions;
}

test("estorno: quem pode e quem nao pode", async () => {
  // Por papel, no catálogo e no resolvedor persistente (inclusive com concessão individual).
  for (const platform of ["super_admin", "platform_admin"] as const) {
    assert.equal(resolvePermissionsForRoles([platform]).includes(KEY), false, `${platform} sozinho`);
    assert.equal((await resolvePersistent([platform])).includes(KEY), false, `${platform} persistente`);
    assert.equal((await resolvePersistent([platform], [KEY])).includes(KEY), false, `${platform} com concessão individual`);
    // E-04: Financeiro não tem a chave por papel; somado à plataforma, também não estorna.
    for (const finance of ["finance", "legacy_finance"] as const) {
      assert.equal(resolvePermissionsForRoles([platform, finance]).includes(KEY), false, `${platform}+${finance}`);
      assert.equal((await resolvePersistent([platform, finance])).includes(KEY), false, `${platform}+${finance} persistente`);
    }
    for (const keeper of ["tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager"] as const) {
      assert.equal((ROLE_PERMISSIONS[keeper] as readonly string[]).includes(KEY), true, `${keeper} tem a chave por papel`);
      assert.equal(resolvePermissionsForRoles([platform, keeper]).includes(KEY), true, `${platform}+${keeper}`);
      assert.equal((await resolvePersistent([platform, keeper])).includes(KEY), true, `${platform}+${keeper} persistente`);
    }
    // O resto do efetivo da plataforma não muda.
    assert.equal(resolvePermissionsForRoles([platform]).includes("charging:settle"), true);
  }

  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter(async () => createMemoryChargeService(), async () => "Operador do balcão"));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const call = async (role: string, permissions?: string) => {
      const w = await world();
      await addCharge(w, "150.00");
      const { receipt } = await pay(w, "150.00");
      const headers = {
        "content-type": "application/json",
        "x-tenant-id": w.tenantId,
        "x-user-id": randomUUID(),
        "x-role": role,
        ...(permissions ? { "x-permissions": permissions } : {}),
      };
      const url = `${base}/impound-processes/${w.processId}/settlement-receipt/${receipt.settlementId}`;
      const body = JSON.stringify({ client_action_id: "acao-1", reason: REASON });
      const response = await fetch(`${url}/reverse`, { method: "POST", headers, body });
      return { w, receipt, url, headers, body, status: response.status, payload: (await response.json()) as { data?: Record<string, unknown>; error?: { reason?: string } } };
    };
    for (const role of ["manager", "tenant_admin", "legacy_yard_supervisor", "legacy_unit_manager"]) {
      const ok = await call(role);
      assert.equal(ok.status, 201, role);
      assert.deepEqual(Object.keys(ok.payload.data!).sort(), [
        "amount", "currency", "id", "reason", "reopenedChargeCount", "replayed", "reversedAt", "reversedByName", "settlementId",
      ]);
      assert.equal(ok.payload.data!.reversedByName, "Operador do balcão");
      assert.equal(JSON.stringify(ok.payload).includes(ok.w.tenantId), false, "sem organização na resposta");
      assert.equal(JSON.stringify(ok.payload).includes(ok.headers["x-user-id"]), false, "sem o identificador do autor");
      if (role === "manager") {
        const again = await fetch(`${ok.url}/reverse`, { method: "POST", headers: ok.headers, body: ok.body });
        assert.equal(again.status, 200);
        assert.equal(((await again.json()) as { data: { replayed: boolean } }).data.replayed, true);
        const read = (await (await fetch(ok.url, { headers: ok.headers })).json()) as { data: { id: string; reversal: Record<string, unknown> } };
        assert.equal(read.data.id, ok.receipt.settlementId, "o recibo continua lá");
        assert.deepEqual(Object.keys(read.data.reversal).sort(), ["reason", "reversedAt", "reversedByName"]);
      }
    }
    for (const [role, permissions] of [
      ["manager", SCREEN],
      ["manager", KEY],
      ["super_admin", undefined],
      ["platform_admin", undefined],
      ["finance", undefined],
      ["legacy_release_operator", undefined],
    ] as const) {
      const denied = await call(role, permissions);
      assert.equal(denied.status, 403, `${role} ${permissions ?? ""}`);
      assert.equal(await due(denied.w), 0, "nada reaberto");
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.equal(M03_FLOW_CONTRACTS["023"].implementation, "active");
});

test("estorno financeiro de processo arrematado preserva cobranças e processo", async () => {
  const w = await world();
  await addCharge(w, "100.00");
  const { receipt } = await pay(w, "100.00");
  const impound = getMemoryImpoundRepositoryForTests();
  const original = impound.findProcessById.bind(impound);
  const patched = mock.method(impound, "findProcessById", async (tenantId: string, id: string) => {
    const process = await original(tenantId, id);
    return process ? { ...process, status: "AUCTIONED" as const } : process;
  });
  try {
    const before = await picture(w);
    const result = await undo(w, receipt.settlementId);
    const after = await picture(w);
    assert.equal(result.reversal.reopenedChargeCount, 0);
    assert.equal(cash(after), 0);
    assert.deepEqual(after.charges, before.charges);
    assert.deepEqual(after.events, before.events);
    assert.equal(after.entries.items.find((item) => item.reversalOf === receipt.entryId)?.amount, 100);
  } finally { patched.mock.restore(); }
});

test("estorno após saída com veículo fora reabre débito sem alterar processo", async () => {
  const w = await world();
  await addCharge(w, "100.00");
  const { receipt } = await pay(w, "100.00");
  const impound = getMemoryImpoundRepositoryForTests();
  const original = impound.findProcessById.bind(impound);
  const patched = mock.method(impound, "findProcessById", async (tenantId: string, id: string) => {
    const process = await original(tenantId, id);
    return process ? { ...process, status: "RELEASED" as const } : process;
  });
  try {
    const before = await picture(w);
    const result = await undo(w, receipt.settlementId, { client_action_id: randomUUID(), reason: REASON, vehicle_location: "OUTSIDE" });
    const after = await picture(w);
    assert.equal(result.reversal.reopenedChargeCount, 1);
    assert.equal(cash(after), 0);
    assert.ok(after.charges.every((charge) => charge.settledAt === undefined));
    assert.equal(after.events.filter((event) => event.type === "STATUS_CHANGE").length, before.events.filter((event) => event.type === "STATUS_CHANGE").length);
  } finally { patched.mock.restore(); }
});

const releasedForReversal = async () => {
  const w = await world();
  await addCharge(w, "100.00");
  const { receipt } = await pay(w, "100.00");
  const impound = getMemoryImpoundRepositoryForTests();
  const yard = getMemoryYardRepositoryForTests();
  const process = (await impound.findProcessById(w.tenantId, w.processId))!;
  const spots = await yard.listSpotsByYard({ tenantId: w.tenantId, yardId: process.yardId! });
  const spot = spots.find((item) => item.currentProcessId === w.processId)!;
  await yard.vacate({ tenantId: w.tenantId, spotId: spot.id, expectedProcessId: w.processId });
  impound.seedProcessForTests({ ...process, status: "RELEASED", frozenAt: new Date(), billingEntryLockedAt: new Date(), billingEnteredAt: process.enteredAt });
  impound.seedReleaseForTests(process.id, new Date());
  const reenter = () => impound.reenterProcessAtomic({
    tenantId: w.tenantId, originProcessId: process.id, yardId: process.yardId!,
    actorId: w.who.userId, clientActionId: randomUUID(), requestHash: randomUUID(),
    reason: "NEW_REMOVAL", occurredAt: new Date(),
  });
  return { w, receipt, impound, yard, spot, reenter };
};

test("estorno de saída indevida devolve veículo à vaga e retoma cobrança", async () => {
  const { w, receipt, impound, yard, spot, reenter } = await releasedForReversal();
  await undo(w, receipt.settlementId, { client_action_id: randomUUID(), reason: REASON, vehicle_location: "IN_YARD", spot_id: spot.id });
  const reopened = (await impound.findProcessById(w.tenantId, w.processId))!;
  assert.equal(reopened.status, "ACTIVE_CUSTODY");
  assert.equal(reopened.frozenAt, undefined);
  assert.equal(reopened.billingEntryLockedAt, undefined);
  assert.equal((await yard.findSpotById(w.tenantId, spot.id))?.currentProcessId, w.processId);
  assert.equal(await due(w), 10000);
  assert.equal(await reasonOf(reenter), "409 reentry_origin_not_exited");
});

test("vagas do estorno respeitam as duas chaves, o processo e o alcance de pátio", async (t) => {
  const { w, receipt, impound, yard, spot } = await releasedForReversal();
  const released = (await impound.findProcessById(w.tenantId, w.processId))!;
  const otherYard = await yard.createYard({ tenantId: w.tenantId, name: "Outro pátio", address: "Rua Y, 1", timezone: "America/Sao_Paulo" });
  const otherArea = await yard.createArea({ tenantId: w.tenantId, yardId: otherYard.id, kind: "BLOCK", name: "Pátio vizinho" });
  await yard.createSpot({ tenantId: w.tenantId, areaId: otherArea.id, code: "FORA" });
  const occupied = await yard.createSpot({ tenantId: w.tenantId, areaId: spot.areaId, code: "OCUPADA" });
  await yard.allocate({ tenantId: w.tenantId, spotId: occupied.id, processId: randomUUID() });
  const blocked = await yard.createSpot({ tenantId: w.tenantId, areaId: spot.areaId, code: "BLOQUEADA" });
  await yard.updateSpot({ tenantId: w.tenantId, spotId: blocked.id, status: "BLOCKED" });

  const otherActorId = randomUUID();
  const scopedImpound = new ImpoundService(impound, undefined, {
    async listByUserForTenant(userId) {
      return [{ scope_type: "YARD", yard_id: userId === otherActorId ? otherYard.id : released.yardId }];
    },
  });
  setChargeScopeHooksForTests({ processReader: (who, id) => scopedImpound.get(who, id) });
  t.after(() => setChargeScopeHooksForTests());

  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const receiptPath = `/impound-processes/${w.processId}/settlement-receipt/${receipt.settlementId}`;
  const headers = { "content-type": "application/json", "x-tenant-id": w.tenantId, "x-user-id": w.who.userId, "x-role": "legacy_yard_supervisor" };
  const request = async (path: string, extraHeaders: Record<string, string> = {}, method = "GET") => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...headers, ...extraHeaders },
      body: method === "POST" ? JSON.stringify({ client_action_id: randomUUID(), reason: REASON }) : undefined,
    });
    const body: unknown = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : await response.text();
    return { status: response.status, body };
  };

  await t.test("supervisor sem yard:read recebe só id e rótulo das vagas livres do pátio do processo", async () => {
    const permissions = resolvePermissionsForRoles(["legacy_yard_supervisor"]);
    assert.ok(permissions.includes(KEY) && permissions.includes(SCREEN));
    assert.equal(permissions.includes("yard:read"), false);
    // O parâmetro extra não muda o pátio selecionado pelo servidor.
    const visible = await request(`${receiptPath}/reverse/spots?yardId=${otherYard.id}`);
    assert.equal(visible.status, 200);
    assert.deepEqual(visible.body, { data: [{ id: spot.id, label: spot.code }] });
  });

  await t.test("a ausência de qualquer uma das chaves devolve 403", async () => {
    for (const permission of [KEY, SCREEN]) {
      const denied = await request(`${receiptPath}/reverse/spots`, { "x-permissions": permission });
      assert.equal(denied.status, 403, `apenas ${permission}`);
    }
  });

  await t.test("outro pátio, outra organização e recibo inexistente devolvem o 404 do estorno", async () => {
    const nonexistent = `/impound-processes/${w.processId}/settlement-receipt/${randomUUID()}/reverse`;
    const expected = await request(nonexistent, {}, "POST");
    assert.equal(expected.status, 404);
    assert.deepEqual(await request(`${nonexistent}/spots`), expected);
    assert.deepEqual(await request(`${receiptPath}/reverse/spots`, { "x-user-id": otherActorId }), expected);
    assert.deepEqual(await request(`${receiptPath}/reverse/spots`, { "x-tenant-id": randomUUID() }), expected);
  });
});

test("N9 memória: retorno aberto recusa o estorno integral; OUTSIDE continua permitido", async () => {
  const { w, receipt, impound, yard, spot, reenter } = await releasedForReversal();
  const { process: child } = await reenter();
  const before = await picture(w);
  const beforeSpot = await yard.findSpotById(w.tenantId, spot.id);
  const request = { client_action_id: randomUUID(), reason: REASON, vehicle_location: "IN_YARD", spot_id: spot.id };
  const outcome = await reasonOf(() => undo(w, receipt.settlementId, request));
  const origin = await impound.findProcessById(w.tenantId, w.processId);
  const returned = await impound.findProcessById(w.tenantId, child.id);
  assert.deepEqual([outcome, origin?.status, returned?.status], ["409 reversal_return_in_progress", "RELEASED", "IN_REMOVAL"]);
  assert.deepEqual(await picture(w), before);
  assert.deepEqual(await yard.findSpotById(w.tenantId, spot.id), beforeSpot);
  const result = await undo(w, receipt.settlementId, { ...request, vehicle_location: "OUTSIDE", spot_id: undefined });
  assert.equal(result.reversal.reopenedChargeCount, 1);
  assert.equal((await impound.findProcessById(w.tenantId, w.processId))?.status, "RELEASED");
});

for (const status of ["CLOSED", "CANCELLED"] as const) {
  test(`N9 memória: retorno ${status} permite estornar no pátio`, async () => {
    const { w, receipt, impound, spot, reenter } = await releasedForReversal();
    const { process } = await reenter();
    impound.seedProcessForTests({ ...process, status });
    await undo(w, receipt.settlementId, { client_action_id: randomUUID(), reason: REASON, vehicle_location: "IN_YARD", spot_id: spot.id });
    assert.equal((await impound.findProcessById(w.tenantId, w.processId))?.status, "ACTIVE_CUSTODY");
    assert.equal((await impound.findProcessById(w.tenantId, process.id))?.status, status);
  });
}
