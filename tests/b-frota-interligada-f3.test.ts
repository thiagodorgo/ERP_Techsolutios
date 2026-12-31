import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { NO_FINANCIAL_REACH } from "../src/modules/financial-entries/financial-yard-scope.js";
import { InMemoryFinancialTitleChangeRepository } from "../src/modules/financial-titles/financial-title-change.repository.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import type { FinancialUowContext } from "../src/modules/financial-uow/financial-uow.js";
import { newFleetYardAccess, reconcileFleetCostInUnit } from "../src/modules/fleet-finance/fleet-cost-link.js";
import type { FleetCost } from "../src/modules/fleet-finance/fleet-cost.types.js";
import { getMemoryFleetCardRepositoryForTests, InMemoryFleetCardRepository } from "../src/modules/fleet-cards/fleet-card.repository.js";
import { fleetCardDueDate } from "../src/modules/fleet-cards/fleet-card.rules.js";
import { FleetCardService, type FleetCardActor } from "../src/modules/fleet-cards/fleet-card.service.js";
import { FuelLogService, getMemoryFuelLogRepositoryForTests, type FuelLogUnitOfWork } from "../src/modules/fuel-logs/fuel-log.service.js";
import type { FuelLogActorContext } from "../src/modules/fuel-logs/fuel-log.types.js";
import { InMemoryVehicleRepository } from "../src/modules/vehicles/vehicle.repository.js";

const reason = (expected: string, status?: number) => (error: unknown) => {
  assert.equal((error as { reason?: string }).reason, expected);
  if (status) assert.equal((error as { statusCode?: number }).statusCode, status);
  return true;
};

/** Meio-dia em São Paulo do dia civil. */
const noon = (day: string) => new Date(`${day}T12:00:00-03:00`);

async function scenario(options: { scope?: typeof NO_FINANCIAL_REACH } = {}) {
  const actor = {
    tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["financial_payables:read"] as Permission[],
  } satisfies FuelLogActorContext;
  const vehicles = new InMemoryVehicleRepository();
  const fuelLogs = getMemoryFuelLogRepositoryForTests();
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const cards = getMemoryFleetCardRepositoryForTests();
  const flags = { cheque: false };
  const finance = {
    findActiveCostCenterIdByName: async () => undefined,
    titles, titleChanges: new InMemoryFinancialTitleChangeRepository(),
    lockActorYardScope: async () => options.scope,
    vehicleBaseYardOn: (id: string, day: Date) => vehicles.baseYardOn(actor.tenantId, id, day),
    abatements: { findActiveByTitle: async () => undefined },
    cheques: { findPendingByTitle: async () => (flags.cheque ? [{ id: "cheque" }] : []) },
    suppliers: { findById: async () => undefined },
    assertPeriodOpenShared: async () => {},
  } as unknown as FinancialUowContext;
  // O ato em memória é serial, como a unidade real (trava por organização).
  let queue = Promise.resolve<unknown>(undefined);
  const unit: FuelLogUnitOfWork = {
    run: (_actor, work) => {
      const next = queue.catch(() => {}).then(() => work({
        fuelLogs, finance,
        readVehicleBaseYard: (id, day) => vehicles.baseYardOn(actor.tenantId, id, day),
        lockFleetCard: (id) => cards.findById(actor.tenantId, id),
        postExit: async () => {}, reverseExit: async () => {}, hasReversedExit: async () => false,
      }));
      queue = next;
      return next;
    },
  };
  const fuel = new FuelLogService(fuelLogs, { unit, resolveVehicle: async () => true, isActiveOperator: async () => true });
  const cardService = new FleetCardService(cards);
  const newVehicle = (baseYardId?: string) => vehicles.create({
    tenantId: actor.tenantId, plate: randomUUID().slice(0, 7), model: "Viatura", baseYardId,
  } as Parameters<typeof vehicles.create>[0]);
  const newCard = (fields: Record<string, unknown> = {}) => cardService.create(actor, {
    label: `Cartão ${randomUUID().replace(/[0-9]/g, "x")}`, operatorName: "Operadora", closingDay: 10, dueDay: 20, ...fields,
  });
  let odometer = 1000;
  const body = (vehicleId: string, day: string, extra: Record<string, unknown> = {}) => ({
    vehicle_id: vehicleId, operator_id: actor.userId, fueled_at: noon(day).toISOString(),
    liters: 30, total_value: 100, odometer: odometer += 10, ...extra,
  });
  const titleOf = (fuelLogId: string) => titles.findActiveBySource(actor.tenantId, "fuel_log", fuelLogId, "payable");
  return { actor, vehicles, fuelLogs, titles, cards, flags, finance, fuel, cardService, newVehicle, newCard, body, titleOf };
}

test("F3H-DIA a conta nasce no pátio que a viatura tinha no dia, também quando o lançamento é retroativo", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: noon("2026-07-01") });
  const { fuel, vehicles, newVehicle, body, titleOf, actor } = await scenario();
  const [north, south] = [randomUUID(), randomUUID()];
  const vehicle = await newVehicle(north);
  // A troca acontece às 23h59 do dia 10: a base do dia 10 já é a nova; a do dia 9 é a antiga.
  t.mock.timers.setTime(new Date("2026-07-10T23:59:59.500-03:00").getTime());
  await vehicles.update({ tenantId: actor.tenantId, vehicleId: vehicle.id, baseYardId: south });
  t.mock.timers.setTime(noon("2026-07-20").getTime());

  const yardOn = async (day: string) => (await titleOf((await fuel.create(actor, body(vehicle.id, day))).fuelLog.id))?.yardId;
  assert.equal(await yardOn("2026-07-09"), north);
  assert.equal(await yardOn("2026-07-10"), south);
  assert.equal(await yardOn("2026-07-20"), south);
  assert.equal(await yardOn("2026-06-30"), undefined, "antes da primeira base conhecida, sem pátio");
});

test("F3H-TROCA trocar a base, corrigir o valor ou a data não muda o pátio da conta que já nasceu", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: noon("2026-07-01") });
  const { fuel, vehicles, newVehicle, body, titleOf, actor } = await scenario();
  const [north, south] = [randomUUID(), randomUUID()];
  const vehicle = await newVehicle(north);
  const { fuelLog } = await fuel.create(actor, body(vehicle.id, "2026-07-01"));
  t.mock.timers.setTime(noon("2026-07-15").getTime());
  await vehicles.update({ tenantId: actor.tenantId, vehicleId: vehicle.id, baseYardId: south });
  await fuel.update(actor, fuelLog.id, { total_value: 90, fueled_at: noon("2026-07-15").toISOString() });
  const title = await titleOf(fuelLog.id);
  assert.equal(title?.amount, 90);
  assert.equal(title?.yardId, north);
});

test("F3H-SEM-BASE viatura sem base gera conta sem pátio", async () => {
  const { fuel, newVehicle, body, titleOf, actor } = await scenario();
  const { fuelLog } = await fuel.create(actor, body((await newVehicle()).id, "2026-07-01"));
  const title = await titleOf(fuelLog.id);
  assert.ok(title);
  assert.equal(title.yardId, undefined);
});

test("F3H-PORTA manutenção e multa usam a mesma porta: pátio do dia do gasto, não o da contabilização", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: noon("2026-07-01") });
  const { finance, vehicles, newVehicle, actor, titles } = await scenario();
  const [north, south] = [randomUUID(), randomUUID()];
  const vehicle = await newVehicle(north);
  t.mock.timers.setTime(noon("2026-08-05").getTime());
  await vehicles.update({ tenantId: actor.tenantId, vehicleId: vehicle.id, baseYardId: south });
  const cost = (sourceType: FleetCost["sourceType"]): FleetCost => ({
    sourceType, sourceId: randomUUID(), vehicleId: vehicle.id, active: true, eligible: true, legacy: false, amount: 50,
    partyName: "Credor", incurredAt: noon("2026-07-20"), postLateAt: noon("2026-08-05"), dueDate: noon("2026-08-30"), description: "Gasto",
  });
  const closed = { ...finance, assertPeriodOpenShared: async (period: string, onClosed: (period: string) => Error) => {
    if (period === "2026-07") throw onClosed(period);
  } } as FinancialUowContext;
  for (const source of ["maintenance_order", "fine"] as const) {
    const outcome = await reconcileFleetCostInUnit(closed, actor, cost(source));
    assert.ok(outcome.kind === "created");
    assert.equal(outcome.title.competencia, "2026-08");
    assert.equal(outcome.title.yardId, north);
  }
  const denied = cost("fine");
  await assert.rejects(reconcileFleetCostInUnit(finance, actor, denied, undefined,
    newFleetYardAccess(NO_FINANCIAL_REACH, () => Object.assign(new Error("x"), { reason: "not_found", statusCode: 404 }))), reason("not_found", 404));
  assert.equal(await titles.findActiveBySource(actor.tenantId, "fine", denied.sourceId, "payable"), undefined);
});

test("F3H-ALCANCE base do dia fora do alcance responde 404 e não grava nada", async () => {
  const { fuel, fuelLogs, newVehicle, body, actor } = await scenario({ scope: NO_FINANCIAL_REACH });
  const vehicle = await newVehicle(randomUUID());
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  await assert.rejects(fuel.create(actor, body(vehicle.id, today)), reason("not_found", 404));
  assert.equal((await fuelLogs.list({ tenantId: actor.tenantId, limit: 10, offset: 0 })).total, 0);
});

test("F3K a compra cai na fatura certa", () => {
  const due = (day: string, closingDay: number, dueDay: number) => fleetCardDueDate(noon(day), { closingDay, dueDay });
  const table: ReadonlyArray<readonly [string, number, number, string]> = [
    // no dia do fechamento entra na fatura que fecha; no dia seguinte, na próxima
    ["2026-07-09", 10, 20, "2026-07-20"], ["2026-07-10", 10, 20, "2026-07-20"], ["2026-07-11", 10, 20, "2026-08-20"],
    // vencimento com dia menor ou igual ao do fechamento é no mês seguinte
    ["2026-07-10", 10, 5, "2026-08-05"], ["2026-07-10", 10, 10, "2026-08-10"], ["2026-07-26", 25, 5, "2026-09-05"],
    // virada de ano
    ["2026-12-31", 30, 10, "2027-02-10"], ["2026-12-30", 30, 10, "2027-01-10"], ["2026-12-26", 25, 28, "2027-01-28"],
    // 29, 30 e 31 em mês mais curto
    ["2026-02-28", 31, 10, "2026-03-10"], ["2026-02-28", 29, 30, "2026-02-28"], ["2028-02-29", 30, 5, "2028-03-05"],
    ["2026-04-30", 31, 31, "2026-05-31"], ["2026-01-31", 30, 31, "2026-02-28"], ["2027-12-31", 31, 31, "2028-01-31"],
  ];
  for (const [day, closing, dueDay, expected] of table) assert.equal(due(day, closing, dueDay), expected, `${day} fecha ${closing} vence ${dueDay}`);
  // 23h30 do dia 10 em São Paulo já é dia 11 em UTC
  assert.equal(fleetCardDueDate(new Date("2026-07-11T02:30:00Z"), { closingDay: 10, dueDay: 20 }), "2026-07-20");
});

test("F3C-NUMERO o número do cartão é recusado por campo e por conteúdo", async () => {
  const { cardService, newCard, actor } = await scenario();
  const refused = reason("card_number_forbidden", 422);
  await assert.rejects(newCard({ card_number: "0000000000000000" }), refused);
  await assert.rejects(newCard({ cvv: "000" }), refused);
  await assert.rejects(newCard({ lastDigits: "12345" }), refused);
  await assert.rejects(newCard({ label: "0000 0000 0000 0000" }), refused);
  await assert.rejects(newCard({ operatorName: "Op 0000-00000" }), refused);
  await assert.rejects(newCard({ label: "Cartão 00000", operatorName: "Op 0000" }), refused, "somados, apelido e operadora");
  await assert.rejects(newCard({ label: "Frota ００００００００００００" }), refused, "dígito em outra escrita");
  const card = await newCard({ label: "Frota 00000", lastDigits: "0042" });
  assert.equal(card.lastDigits, "0042");
  await assert.rejects(cardService.update(actor, card.id, { operatorName: "Op 0000" }), refused, "a edição soma o que já estava gravado");
  await assert.rejects(newCard({ label: "frota 00000" }), reason("duplicate_fleet_card", 409));
  for (const closingDay of [0, 32, 1.5, "10"]) await assert.rejects(newCard({ closingDay }), reason("invalid_day", 400));
  assert.equal((await cardService.update(actor, card.id, { last_digits: null })).lastDigits, undefined);
});

test("F3C-OBRIGATORIOS sem apelido, operadora, fechamento ou vencimento o cartão não nasce, e a recusa aponta o campo", async () => {
  const { cardService, actor } = await scenario();
  const complete = { label: "Diesel", operator_name: "Operadora", closing_day: 10, due_day: 20 };
  const before = (await cardService.list(actor)).items.length;
  for (const [key, field] of [["label", "label"], ["operator_name", "operatorName"], ["closing_day", "closingDay"], ["due_day", "dueDay"]] as const) {
    const { [key]: _missing, ...body } = complete;
    await assert.rejects(cardService.create(actor, body), (error: { status?: number; reason?: string; field?: string }) => {
      assert.deepEqual([error.reason, error.field], ["required_field", field]);
      return true;
    });
  }
  assert.equal((await cardService.list(actor)).items.length, before, "nenhuma recusa grava");
  assert.equal((await cardService.create(actor, complete)).label, "Diesel");
});

test("F3C-ACESSO só quem vê a empresa inteira grava; ler exige contas a pagar; outra organização não existe", async () => {
  const { actor, newCard, cardService } = await scenario();
  const restricted = new (class extends InMemoryFleetCardRepository {
    override async isOrganizationWide() { return false; }
  })();
  const fields = { label: "Pátio", operatorName: "Operadora", closingDay: 1, dueDay: 2 };
  await assert.rejects(new FleetCardService(restricted).create(actor, fields), reason("organization_scope_required", 403));
  await assert.rejects(new FleetCardService(restricted).update(actor, randomUUID(), fields), reason("organization_scope_required", 403));
  const noPayables: FleetCardActor = { ...actor, permissions: ["fuel_logs:read"] };
  await assert.rejects(cardService.list(noPayables), reason("direction_forbidden", 403));
  await assert.rejects(cardService.listInvoices(noPayables, {}), reason("direction_forbidden", 403));
  const card = await newCard();
  await assert.rejects(cardService.update({ ...actor, tenantId: randomUUID() }, card.id, { dueDay: 3 }), reason("not_found", 404));
});

test("F3E-CRIAR o servidor calcula o vencimento; cartão ausente, inativo, alheio ou vencimento digitado são recusados", async () => {
  const { fuel, newVehicle, newCard, cardService, body, titleOf, actor } = await scenario();
  const vehicle = await newVehicle();
  const card = await newCard();
  const paid = (extra: Record<string, unknown>) => fuel.create(actor, body(vehicle.id, "2026-07-11", { payment_mode: "fleet_card", ...extra }));
  const { fuelLog } = await paid({ fleet_card_id: card.id });
  assert.equal(fuelLog.paymentDueDate, "2026-08-20");
  assert.equal((await titleOf(fuelLog.id))?.dueDate.toISOString(), "2026-08-20T03:00:00.000Z");
  await assert.rejects(paid({}), reason("fleet_card_required", 422));
  await assert.rejects(paid({ fleet_card_id: randomUUID() }), reason("fleet_card_unavailable", 422));
  await assert.rejects(paid({ fleet_card_id: card.id, payment_due_date: "2026-07-20" }), reason("fleet_card_due_date_mismatch", 422));
  await assert.rejects(paid({ fleet_card_id: card.id, payment_mode: "on_account" }), reason("fleet_card_mode_conflict", 422));
  await cardService.update(actor, card.id, { isActive: false });
  await assert.rejects(paid({ fleet_card_id: card.id }), reason("fleet_card_unavailable", 422));
});

test("F3E-EDITAR data e cartão recalculam; regra nova do cartão não mexe em compra antiga; sair do cartão desfaz o vínculo", async () => {
  const { fuel, newVehicle, newCard, cardService, body, titleOf, actor } = await scenario();
  const vehicle = await newVehicle();
  const [first, second] = [await newCard(), await newCard({ closingDay: 25, dueDay: 5 })];
  const { fuelLog } = await fuel.create(actor, body(vehicle.id, "2026-07-10", { payment_mode: "fleet_card", fleet_card_id: first.id }));
  assert.equal(fuelLog.paymentDueDate, "2026-07-20");
  await cardService.update(actor, first.id, { closingDay: 1, dueDay: 28, isActive: false });
  const kept = await fuel.update(actor, fuelLog.id, { total_value: 80 });
  assert.equal(kept.fuelLog.paymentDueDate, "2026-07-20");
  const moved = await fuel.update(actor, fuelLog.id, { fueled_at: noon("2026-07-11").toISOString() });
  assert.equal(moved.fuelLog.paymentDueDate, "2026-08-28", "a data nova usa a regra de agora, mesmo com o cartão desativado");
  const swapped = await fuel.update(actor, fuelLog.id, { fleet_card_id: second.id });
  assert.deepEqual([swapped.fuelLog.fleetCardId, swapped.fuelLog.paymentDueDate], [second.id, "2026-08-05"]);
  await assert.rejects(fuel.update(actor, fuelLog.id, { fleet_card_id: first.id }), reason("fleet_card_unavailable"));
  assert.equal((await titleOf(fuelLog.id))?.dueDate.toISOString().slice(0, 10), "2026-08-05");
  const left = await fuel.update(actor, fuelLog.id, { payment_mode: "on_account", payment_due_date: "2026-09-01" });
  assert.deepEqual([left.fuelLog.fleetCardId, left.fuelLog.paymentDueDate], [undefined, "2026-09-01"]);
  await assert.rejects(fuel.update(actor, fuelLog.id, { payment_mode: "fleet_card" }), reason("fleet_card_required", 422));
});

test("F3E-PAGA conta já paga não troca de cartão, mesmo com igual vencimento e valor", async () => {
  const { fuel, fuelLogs, titles, newVehicle, newCard, body, titleOf, actor } = await scenario();
  const [first, twin] = [await newCard(), await newCard()];
  const { fuelLog } = await fuel.create(actor, body((await newVehicle()).id, "2026-07-10", { payment_mode: "fleet_card", fleet_card_id: first.id }));
  const title = await titleOf(fuelLog.id);
  await titles.applyPaymentGuarded({
    tenantId: actor.tenantId, financialTitleId: title!.id, amount: 100, updatedBy: actor.userId,
  });
  assert.equal((await titleOf(fuelLog.id))?.paidAmount, 100);
  await assert.rejects(fuel.update(actor, fuelLog.id, { fleet_card_id: twin.id }), reason("fleet_cost_already_paid", 409));
  assert.equal((await fuelLogs.findById(actor.tenantId, fuelLog.id))?.fleetCardId, first.id);
});

test("F3R repetir o pedido gera uma conta só (dois ao mesmo tempo: -db); outro cartão com a mesma chave é conflito", async () => {
  const { fuel, fuelLogs, titles, newVehicle, newCard, body, actor } = await scenario();
  const [card, other] = [await newCard(), await newCard()];
  const request = body((await newVehicle()).id, "2026-07-10", { payment_mode: "fleet_card", fleet_card_id: card.id, client_action_id: randomUUID() });
  const first = await fuel.createOrReplay(actor, request);
  const again = await fuel.createOrReplay(actor, request);
  assert.deepEqual([first.replayed, again.replayed, again.entry.fuelLog.id], [false, true, first.entry.fuelLog.id]);
  await assert.rejects(fuel.createOrReplay(actor, { ...request, fleet_card_id: other.id }), reason("client_action_conflict", 409));
  assert.equal((await fuelLogs.list({ tenantId: actor.tenantId, limit: 10, offset: 0 })).total, 1);
  assert.equal((await titles.list({ tenantId: actor.tenantId, limit: 10, offset: 0 })).total, 1);
});

test("F3FAT a fatura junta as contas do cartão com o mesmo vencimento e pátio, com situação e indicadores", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: noon("2026-07-01") });
  const { fuel, cardService, titles, newVehicle, newCard, body, titleOf, actor } = await scenario();
  const [north, south] = [randomUUID(), randomUUID()];
  const [a, b] = [await newVehicle(north), await newVehicle(south)];
  const card = await newCard({ label: "Diesel" });
  const buy = async (vehicleId: string, day: string, value: number) =>
    (await fuel.create(actor, body(vehicleId, day, { payment_mode: "fleet_card", fleet_card_id: card.id, total_value: value }))).fuelLog.id;
  const paidId = await buy(a.id, "2026-07-02", 10.1);
  await buy(a.id, "2026-07-10", 20.2);
  await buy(b.id, "2026-07-10", 5);
  await buy(a.id, "2026-07-11", 7);
  await buy(a.id, "2026-07-11", 1).then((id) => fuel.update(actor, id, { is_active: false }));
  const paid = await titleOf(paidId);
  await titles.applyPaymentGuarded({
    tenantId: actor.tenantId, financialTitleId: paid!.id, amount: 10.1, updatedBy: actor.userId,
  });

  const page = await cardService.listInvoices(actor, {}, noon("2026-07-21"));
  const rows = page.items.map(({ dueDate, yardId, purchases, totalCents, openCents, status }) => [dueDate, yardId, purchases, totalCents, openCents, status]);
  assert.deepEqual(rows.sort(), [
    ["2026-07-20", north, 2, 3030, 2020, "overdue"], ["2026-07-20", south, 1, 500, 500, "overdue"], ["2026-08-20", north, 1, 700, 700, "open"],
  ].sort());
  assert.deepEqual(page.summary, { open: { invoices: 1, cents: 700 }, overdue: { invoices: 2, cents: 2520 }, paid: { invoices: 0, cents: 0 } });
  assert.equal((await cardService.listInvoices(actor, {}, noon("2026-07-20"))).summary.overdue.invoices, 0, "no dia do vencimento ainda não venceu");
  assert.equal((await cardService.listInvoices(actor, { status: "open" }, noon("2026-07-21"))).total, 1);
  const titlesOf = await cardService.listInvoiceTitles(actor, { fleet_card_id: card.id, due_date: "2026-07-20", yard_id: north });
  assert.deepEqual(titlesOf.items.map(({ amount }) => amount), [10.1, 20.2]);
  await assert.rejects(cardService.listInvoiceTitles(actor, { fleet_card_id: card.id, due_date: "2026-07-20" }), reason("invoice_not_found", 404));
  const stranger = { ...actor, tenantId: randomUUID() };
  assert.equal((await cardService.listInvoices(stranger, {})).total, 0);
});
