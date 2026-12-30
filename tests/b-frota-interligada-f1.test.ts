import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import { NO_FINANCIAL_REACH } from "../src/modules/financial-entries/financial-yard-scope.js";
import { FuelLogService, type FuelLogUnitOfWork } from "../src/modules/fuel-logs/fuel-log.service.js";
import { InMemoryFinancialTitleRepository, periodClosedError } from "../src/modules/financial-titles/financial-title.repository.js";
import { InMemoryFinancialTitleChangeRepository } from "../src/modules/financial-titles/financial-title-change.repository.js";
import type { FinancialUowContext } from "../src/modules/financial-uow/financial-uow.js";
import type { FuelLogActorContext } from "../src/modules/fuel-logs/fuel-log.types.js";

const actor: FuelLogActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const isActiveOperator = async (requester: FuelLogActorContext, id: string) =>
  requester.tenantId === actor.tenantId && id === actor.userId;
const vehicle = randomUUID();
const supplier = randomUUID();

function fixture(scope?: typeof NO_FINANCIAL_REACH) {
  const fuelLogs = new InMemoryFuelLogRepository();
  const titles = new InMemoryFinancialTitleRepository();
  const changes = new InMemoryFinancialTitleChangeRepository();
  const periods: string[] = [];
  const events: string[] = [];
  const observedTitles = new Proxy(titles, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === "findActiveBySource") return (...args: Parameters<typeof titles.findActiveBySource>) => { events.push("source"); return target.findActiveBySource(...args); };
    if (key === "findByIdForUpdate") return (...args: Parameters<typeof titles.findByIdForUpdate>) => { events.push("lock"); return target.findByIdForUpdate(...args); };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const fleetCostCenterId = randomUUID();
  const flags = { abatement: false, cheque: false, closed: "", activeStockExit: false, baseYardId: undefined as string | undefined };
  const finance = {
    findActiveCostCenterIdByName: async (name: string) => name === "Frota" ? fleetCostCenterId : undefined,
    titles: observedTitles, titleChanges: changes, lockActorYardScope: async () => scope,
    abatements: { findActiveByTitle: async () => flags.abatement ? { id: "abatement" } : undefined },
    cheques: { findPendingByTitle: async () => flags.cheque ? [{ id: "cheque" }] : [] },
    suppliers: { findById: async () => ({ id: supplier, name: "Fornecedor de teste" }) },
    assertPeriodOpenShared: async (period: string) => { periods.push(period); events.push(`period:${period}`); if (flags.closed === period) throw periodClosedError(); },
  } as unknown as FinancialUowContext;
  const unit: FuelLogUnitOfWork = {
    run: async (_actor, work) => work({
      fuelLogs, finance, // A base conhecida vale a partir de 10/07 (São Paulo); antes disso, a viatura não tinha base registrada.
      readVehicleBaseYard: async (_vehicleId: string, day: Date) => day >= new Date("2026-07-10T03:00:00Z") ? flags.baseYardId : undefined,
      postExit: async () => {}, reverseExit: async (id) => { events.push(`reverse:${id}`); }, hasReversedExit: async () => false,
    } as Parameters<typeof work>[0]),
  };
  const service = new FuelLogService(fuelLogs, {
    unit, resolveVehicle: async () => true, isActiveOperator,
    resolveSupplier: async () => ({ id: supplier, name: "Fornecedor de teste" }),
    hasActiveStockExit: async () => flags.activeStockExit,
  });
  return { service, fuelLogs, titles, changes, periods, flags, events, fleetCostCenterId };
}

test("[FI-01] posto externo cria conta pelo gasto e replay não duplica", async () => {
  const { service, titles, periods } = fixture();
  const body = {
    vehicle_id: vehicle, operator_id: actor.userId, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000, client_action_id: randomUUID(), payment_due_date: "2026-07-20",
  };
  const first = await service.create(actor, body);
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.ok(title, "abastecimento externo não gerou conta");
  assert.equal(title.amount, 123.45);
  assert.equal(title.partyId, supplier);
  assert.equal(title.dueDate.toISOString().slice(0, 10), "2026-07-20");
  assert.equal(title.description, "Abastecimento da frota");
  assert.equal(title.createdBy, actor.userId);
  assert.deepEqual(periods, ["2026-07"]);
  const replay = await service.create(actor, body);
  assert.equal(replay.fuelLog.id, first.fuelLog.id);
  assert.equal((await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable"))?.id, title.id);
  assert.deepEqual(periods, ["2026-07"]);
});

test("T-F6-CENTRO cria o título no centro Frota configurado e preserva a reclassificação", async () => {
  const { service, titles, fleetCostCenterId } = fixture();
  const { fuelLog } = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000,
  });
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", fuelLog.id, "payable");
  assert.ok(title);
  assert.equal(title.costCenterId, fleetCostCenterId);

  const otherCenterId = randomUUID();
  await titles.update({ tenantId: actor.tenantId, financialTitleId: title.id, costCenterId: otherCenterId });
  await service.update(actor, fuelLog.id, { total_value: 130 });
  const after = await titles.findById(actor.tenantId, title.id);
  assert.equal(after?.amount, 130);
  assert.equal(after?.costCenterId, otherCenterId);
});

test("[F3-PATIO] título conserva o pátio do dia após troca da base da viatura", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-10T12:00:00Z") });
  const { service, titles, flags } = fixture();
  const firstYard = randomUUID();
  const secondYard = randomUUID();
  flags.baseYardId = firstYard;
  const body = { vehicle_id: vehicle, operator_id: actor.userId, fueled_at: new Date().toISOString(),
    liters: 30, total_value: 123.45, odometer: 1000 };
  const first = await service.create(actor, body);
  assert.equal((await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable"))?.yardId, firstYard);
  flags.baseYardId = secondYard;
  await service.update(actor, first.fuelLog.id, { total_value: 110 });
  const previous = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.equal(previous?.amount, 110);
  assert.equal(previous?.yardId, firstYard);
  const second = await service.create(actor, { ...body, odometer: 1010 });
  assert.equal((await titles.findActiveBySource(actor.tenantId, "fuel_log", second.fuelLog.id, "payable"))?.yardId, secondYard);
  const previousDay = await service.create(actor, { ...body, fueled_at: "2026-07-10T02:59:59Z", odometer: 1020 });
  assert.equal((await titles.findActiveBySource(actor.tenantId, "fuel_log", previousDay.fuelLog.id, "payable"))?.yardId, undefined);
});

test("[FI-03] corrigir o valor do gasto corrige a mesma conta e registra histórico", async () => {
  const { service, titles, changes } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000,
  });
  const before = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.ok(before);
  await service.update(actor, first.fuelLog.id, { total_value: 100 });
  const after = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.equal(after?.id, before.id);
  assert.equal(after?.amount, 100);
  assert.ok((await changes.listByTitle(actor.tenantId, before.id, 20)).some((row) => row.kind === "updated"));
});

test("[FI-04] desativar retira a conta e reativar cria outra", async () => {
  const { service, titles } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000,
  });
  const before = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.ok(before);
  await service.update(actor, first.fuelLog.id, { is_active: false });
  assert.equal(await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable"), undefined);
  await service.update(actor, first.fuelLog.id, { is_active: true });
  const after = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.ok(after);
  assert.notEqual(after.id, before.id);
});

test("[FI-03] autor corrige o gasto e sua conta automática sem alcance financeiro", async () => {
  const { service, fuelLogs, titles } = fixture(NO_FINANCIAL_REACH);
  const { fuelLog } = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000,
  });
  const readTitle = () => titles.findActiveBySource(actor.tenantId, "fuel_log", fuelLog.id, "payable");
  const before = await readTitle();
  assert.ok(before);
  assert.equal(before.yardId, undefined);

  await assert.rejects(
    () => service.update({ ...actor, userId: randomUUID() }, fuelLog.id, { total_value: 200 }),
    { reason: "title_not_found" },
  );
  assert.equal((await fuelLogs.findById(actor.tenantId, fuelLog.id))?.totalValue, 123.45);
  assert.deepEqual(await readTitle(), before);

  await service.update(actor, fuelLog.id, { total_value: 100 });
  const after = await readTitle();
  assert.equal(after?.id, before.id);
  assert.equal(after?.amount, 100);
  assert.equal(after?.yardId, undefined);
});

test("[FI-08] título gerido pela frota não muda valor nem é excluído no Financeiro", async () => {
  const { getMemoryFuelLogRepositoryForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const { createMemoryFinancialTitleService, resetFinancialTitleRuntimeForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
  resetFinancialTitleRuntimeForTests();
  const fuel = await getMemoryFuelLogRepositoryForTests().create({
    tenantId: actor.tenantId, vehicleId: vehicle, fueledAt: new Date("2026-07-10T12:00:00Z"),
    fuelType: "diesel", liters: 30, totalValue: 123.45, odometer: 1000, stationType: "external", paymentMode: "on_account", isActive: true,
  });
  const svc = createMemoryFinancialTitleService();
  const finActor = { ...actor, permissions: ["financial_titles:read", "financial_titles:create", "financial_titles:update", "financial_titles:delete"] as const };
  const title = await svc.createForSource(finActor, {
    sourceType: "fuel_log", sourceId: fuel.id, direction: "payable", partyType: "other", partyName: "Posto",
    amount: 123.45, issueDate: fuel.fueledAt, dueDate: fuel.fueledAt,
  });
  const denied = (error: any) => error.statusCode === 409 && error.reason === "title_owned_by_fleet";
  await assert.rejects(() => svc.update(finActor, title.id, { amount: 99 }), denied);
  await assert.rejects(() => svc.update(finActor, title.id, { due_date: "2026-08-20" }), denied);
  await assert.rejects(() => svc.changeStatus(finActor, title.id, { status: "cancelled" }), denied);
  await assert.rejects(() => svc.delete(finActor, title.id), denied);
  assert.equal((await svc.get(finActor, title.id)).amount, 123.45);
});

test("[FI-03] corrigir o vencimento atualiza gasto e conta", async () => {
  const { service, titles } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000, payment_due_date: "2026-07-20",
  });
  const updated = await service.update(actor, first.fuelLog.id, { payment_due_date: "2026-07-25" });
  assert.equal(updated.fuelLog.paymentDueDate, "2026-07-25");
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.equal(title?.dueDate.toISOString().slice(0, 10), "2026-07-25");
});

test("[FI-06] abastecimento gerado pelo RDV guarda a forma reservada", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const created = await service.createFromExpenseReport(actor, {
    vehicle_id: vehicle, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  assert.equal(created.fuelLog.paymentMode, "expense_report");
});

test("[FI-03] informar fornecedor corrige tipo e favorecido da conta", async () => {
  const { service, titles } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  await service.update(actor, first.fuelLog.id, { supplier_id: supplier });
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.equal(title?.partyId, supplier);
  assert.equal(title?.partyType, "supplier");
  assert.equal(title?.partyName, "Fornecedor de teste");
});

test("[FI-01] pago na hora vence na data do abastecimento", async () => {
  const { service, titles } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
    payment_mode: "paid_now", payment_due_date: "2026-08-01",
  });
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.ok(title);
  assert.equal(title.dueDate.toISOString().slice(0, 10), "2026-07-10");
});

test("[FI-05] pagamento, abatimento ou cheque pendente recusam alteração do custo", async () => {
  for (const kind of ["payment", "abatement", "cheque"] as const) {
    const { service, titles, flags } = fixture();
    const first = await service.create(actor, {
      vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
    });
    const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
    assert.ok(title);
    if (kind === "payment") await titles.applyPaymentGuarded({ tenantId: actor.tenantId, financialTitleId: title.id, amount: 10 });
    if (kind === "abatement") flags.abatement = true;
    if (kind === "cheque") flags.cheque = true;
    await assert.rejects(() => service.update(actor, first.fuelLog.id, { total_value: 100 }), (error: any) => error.statusCode === 409 && error.reason === "fleet_cost_already_paid", kind);
    assert.equal((await titles.findById(actor.tenantId, title.id))?.amount, 123.45);
  }
});

test("[FI-01] modo interno não pode esconder gasto de posto externo", async () => {
  const { service } = fixture();
  await assert.rejects(() => service.create(actor, {
    vehicle_id: vehicle, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
    payment_mode: "internal",
  }), (error: any) => error.statusCode === 422 && error.reason === "payment_mode_station_conflict");
});

test("[FI-06] forma reservada de gasto do RDV não pode ser alterada pela Frota", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const created = await service.createFromExpenseReport(actor, {
    vehicle_id: vehicle, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  await assert.rejects(() => service.update(actor, created.fuelLog.id, { payment_mode: "on_account" }),
    (error: any) => error.statusCode === 409 && error.reason === "fuel_payment_mode_reserved");
  await assert.rejects(() => service.update(actor, created.fuelLog.id, { total_value: 100 }),
    { statusCode: 409, reason: "fuel_payment_mode_reserved" });
  assert.equal((await service.get(actor, created.fuelLog.id)).fuelLog.totalValue, 123.45);
});

test("T-F7-CARTAO inclui o legado de cartão na revisão sem alterar o vencimento confirmado", async () => {
  const { service, fuelLogs, titles } = fixture();
  const fuel = {
    tenantId: actor.tenantId, vehicleId: vehicle, operatorId: actor.userId, supplierId: supplier,
    fueledAt: new Date("2026-07-10T12:00:00Z"), fuelType: "diesel", liters: 30,
    totalValue: 123.45, odometer: 1000, stationType: "external", paymentMode: "fleet_card",
  } as const;
  const dated = await fuelLogs.create({ ...fuel, paymentDueDate: "2026-08-10" });
  const undated = await fuelLogs.create({ ...fuel, odometer: 1010 });
  const review = await service.listPayableReview(actor, {});
  assert.deepEqual(review.items.map(({ id }) => id), [dated.id]);
  assert.deepEqual(review.needsDueDate.map(({ id }) => id), [undated.id]);
  assert.equal(await titles.findActiveBySource(actor.tenantId, "fuel_log", dated.id, "payable"), undefined);

  const result = await service.confirmPayableReview(actor, { items: review.items });
  assert.deepEqual(await service.confirmPayableReview(actor, { items: review.items }), result);
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", dated.id, "payable");
  assert.ok(title);
  assert.deepEqual(result, [{ id: dated.id, titleId: title.id }]);
  assert.equal(title.amount, 123.45);
  assert.equal(title.dueDate.toISOString().slice(0, 10), "2026-08-10");
  assert.equal(await titles.findActiveBySource(actor.tenantId, "fuel_log", undated.id, "payable"), undefined);
  assert.deepEqual((await service.listPayableReview(actor, {})).items, []);
});

test("[FI-03-LEGADO] corrigir valor preserva vencimento, competência e favorecido da conta antiga", async () => {
  const { service, fuelLogs, titles } = fixture();
  const log = await fuelLogs.create({
    tenantId: actor.tenantId, vehicleId: vehicle, operatorId: actor.userId, supplierId: supplier,
    fueledAt: new Date("2026-07-10T12:00:00Z"), fuelType: "diesel", liters: 30,
    totalValue: 123.45, odometer: 1000, stationType: "external", paymentMode: "not_informed",
  });
  const original = await titles.create({
    tenantId: actor.tenantId, direction: "payable", partyType: "other", partyName: "Favorecido original",
    description: "Abastecimento antigo", amount: 123.45, currency: "BRL",
    issueDate: new Date("2026-08-01T15:00:00Z"), dueDate: new Date("2026-09-10T03:00:00Z"),
    status: "open", competencia: "2026-08", sourceType: "fuel_log", sourceId: log.id,
    createdBy: actor.userId,
  });
  await service.update(actor, log.id, {
    total_value: 130, fueled_at: log.fueledAt.toISOString(), supplier_id: supplier, notes: "Ajuste",
  });
  const saved = await titles.findById(actor.tenantId, original.id);
  assert.equal(saved?.amount, 130);
  assert.deepEqual(saved?.dueDate, original.dueDate);
  assert.deepEqual(saved?.issueDate, original.issueDate);
  assert.equal(saved?.competencia, original.competencia);
  assert.equal(saved?.partyType, original.partyType);
  assert.equal(saved?.partyId, original.partyId);
  assert.equal(saved?.partyName, original.partyName);
});

test("[F0-TANQUE-TEXTO] desativação textual devolve a baixa do tanque", async () => {
  const { service, fuelLogs, events, flags } = fixture();
  const log = await fuelLogs.create({
    tenantId: actor.tenantId, vehicleId: vehicle, operatorId: actor.userId,
    fueledAt: new Date("2026-07-10T12:00:00Z"), fuelType: "diesel", liters: 30,
    totalValue: 123.45, odometer: 1000, stationType: "internal", paymentMode: "internal",
  });
  flags.activeStockExit = true;
  await service.update(actor, log.id, { is_active: "false", liters: log.liters });
  assert.equal((await fuelLogs.findById(actor.tenantId, log.id))?.isActive, false);
  assert.deepEqual(events.filter((event) => event.startsWith("reverse:")), [`reverse:${log.id}`]);
});

test("[FI-03] corrigir a data do abastecimento atualiza emissão e competência", async () => {
  const { service, titles, changes, periods } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  const updated = await service.update(actor, first.fuelLog.id, { fueled_at: "2026-08-12T12:00:00Z" });
  assert.equal(updated.fuelLog.fueledAt.toISOString(), "2026-08-12T12:00:00.000Z");
  const title = await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable");
  assert.equal(title?.issueDate.toISOString(), "2026-08-12T12:00:00.000Z");
  assert.equal(title?.competencia, "2026-08");
  assert.ok(title);
  const updatedHistory = (await changes.listByTitle(actor.tenantId, title.id, 20)).find((entry) => entry.kind === "updated");
  assert.deepEqual(updatedHistory?.changes, {
    issueDate: { from: "2026-07-10T12:00:00.000Z", to: "2026-08-12T12:00:00.000Z" },
    competencia: { from: "2026-07", to: "2026-08" },
  });
  assert.deepEqual(periods.slice(1, 3), ["2026-07", "2026-08"]);
});

test("[FI-06] observação não cria retroativamente conta ausente", async () => {
  const { service, fuelLogs, titles } = fixture();
  const withoutFinance = new FuelLogService(fuelLogs, { resolveVehicle: async () => true, isActiveOperator });
  const first = await withoutFinance.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  await service.update(actor, first.fuelLog.id, { notes: "observação corrigida" });
  assert.equal(await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable"), undefined);
});

test("[F5-ABASTECIMENTO] gasto a prazo tardio mantém a data real e reaproveita a competência no reenvio e na correção", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-08-13T12:00:00Z") });
  const { service, titles, flags } = fixture();
  flags.closed = "2026-07";
  const input = {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z",
    liters: 30, total_value: 123.45, odometer: 1000, client_action_id: randomUUID(),
  };
  const first = await service.createOrReplay(actor, input);
  const replay = await service.createOrReplay(actor, input);
  assert.equal(first.replayed, false);
  assert.equal(first.entry.fuelLog.fueledAt.toISOString(), new Date(input.fueled_at).toISOString());
  const posting = { incurredPeriod: "2026-07", postedPeriod: "2026-08" };
  assert.deepEqual(first.entry.accountingPosting, posting);
  assert.deepEqual(replay.entry.accountingPosting, posting);
  assert.equal(replay.replayed, true);
  const source = () => titles.findActiveBySource(actor.tenantId, "fuel_log", first.entry.fuelLog.id, "payable");
  const original = await source();
  assert.equal(original?.competencia, "2026-08");
  assert.equal(original?.dueDate.toISOString().slice(0, 10), "2026-07-10");
  await service.update(actor, first.entry.fuelLog.id, { total_value: 135 });
  assert.deepEqual([(await source())?.id, (await source())?.amount, (await source())?.competencia], [original?.id, 135, "2026-08"]);
});

test("[FI-07] data só muda se as duas competências estão abertas; observação passa", async () => {
  for (const closed of ["2026-07", "2026-08"]) {
    const { service, titles, flags } = fixture();
    const first = await service.create(actor, {
      vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
    });
    flags.closed = closed;
    await assert.rejects(() => service.update(actor, first.fuelLog.id, { fueled_at: "2026-08-12T12:00:00Z" }),
      (error: any) => error.statusCode === 422 && error.reason === "period_closed", closed);
    assert.equal((await service.get(actor, first.fuelLog.id)).fuelLog.fueledAt.toISOString(), "2026-07-10T12:00:00.000Z");
    assert.equal((await titles.findActiveBySource(actor.tenantId, "fuel_log", first.fuelLog.id, "payable"))?.competencia, "2026-07");
    if (closed === "2026-07") {
      const changed = await service.update(actor, first.fuelLog.id, { notes: "texto ajustado" });
      assert.equal(changed.fuelLog.notes, "texto ajustado");
    }
  }
});

test("[FI-03] alteração financeira compara sob trava depois de prender o período", async () => {
  const { service, events } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, operator_id: actor.userId, fueled_at: "2026-07-10T12:00:00Z", liters: 30, total_value: 123.45, odometer: 1000,
  });
  events.length = 0;
  await service.update(actor, first.fuelLog.id, { total_value: 123.45 });
  assert.deepEqual(events, ["source", "period:2026-07", "source", "source", "period:2026-07", "lock"]);
});

test("[FI-05] rollback em memória não apaga outro abastecimento da organização", async () => {
  const fuelLogs = new InMemoryFuelLogRepository();
  const service = new FuelLogService(fuelLogs, {});
  const base = { tenantId: actor.tenantId, vehicleId: vehicle, fueledAt: new Date("2026-07-10T12:00:00Z"), fuelType: "diesel", liters: 10, totalValue: 100, odometer: 1000, stationType: "external", isActive: true };
  const original = await fuelLogs.create(base);
  let otherId = "";
  await assert.rejects(() => service.runMemoryUnit(actor, async (unit) => {
    await unit.fuelLogs.update({ tenantId: actor.tenantId, fuelLogId: original.id, totalValue: 50 });
    otherId = (await fuelLogs.create({ ...base, odometer: 1100 })).id;
    throw new Error("falha da unidade");
  }, true), /falha da unidade/);
  assert.equal((await fuelLogs.findById(actor.tenantId, original.id))?.totalValue, 100);
  assert.ok(await fuelLogs.findById(actor.tenantId, otherId), "operação alheia não pode ser apagada");
});

test("[FI-08] unidade financeira de memória não importa o serviço da Frota", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/modules/financial-uow/financial-uow.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /import\(["'][^"']*fuel-logs\/fuel-log\.service\.js["']\)/);
});

test("[FI-03] reconciliação recebe contrato genérico sem importar modelo da Frota", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/modules/fleet-finance/fleet-cost-link.ts", import.meta.url), "utf8");
  assert.match(source, /cost:\s*FleetCost/);
  assert.doesNotMatch(source, /from\s+["'][^"']*fuel-logs\//);
});
