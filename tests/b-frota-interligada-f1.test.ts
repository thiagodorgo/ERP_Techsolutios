import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import { FuelLogService, type FuelLogUnitOfWork } from "../src/modules/fuel-logs/fuel-log.service.js";
import { InMemoryFinancialTitleRepository } from "../src/modules/financial-titles/financial-title.repository.js";
import { InMemoryFinancialTitleChangeRepository } from "../src/modules/financial-titles/financial-title-change.repository.js";
import type { FinancialUowContext } from "../src/modules/financial-uow/financial-uow.js";
import type { FuelLogActorContext } from "../src/modules/fuel-logs/fuel-log.types.js";

const actor: FuelLogActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const vehicle = randomUUID();
const supplier = randomUUID();

function fixture() {
  const fuelLogs = new InMemoryFuelLogRepository();
  const titles = new InMemoryFinancialTitleRepository();
  const changes = new InMemoryFinancialTitleChangeRepository();
  const periods: string[] = [];
  const finance = {
    titles, titleChanges: changes,
    abatements: { findActiveByTitle: async () => undefined },
    cheques: { findPendingByTitle: async () => [] },
    suppliers: { findById: async () => ({ id: supplier, name: "Fornecedor de teste" }) },
    assertPeriodOpenShared: async (period: string) => { periods.push(period); },
  } as unknown as FinancialUowContext;
  const unit: FuelLogUnitOfWork = {
    run: async (_actor, work) => work({
      fuelLogs, finance,
      postExit: async () => {}, reverseExit: async () => {}, hasReversedExit: async () => false,
    } as Parameters<typeof work>[0]),
  };
  const service = new FuelLogService(fuelLogs, {
    unit, resolveVehicle: async () => true,
    resolveSupplier: async () => ({ id: supplier, name: "Fornecedor de teste" }),
  });
  return { service, titles, changes, periods };
}

test("[FI-01] posto externo cria conta pelo gasto e replay não duplica", async () => {
  const { service, titles, periods } = fixture();
  const body = {
    vehicle_id: vehicle, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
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

test("[FI-03] corrigir o valor do gasto corrige a mesma conta e registra histórico", async () => {
  const { service, titles, changes } = fixture();
  const first = await service.create(actor, {
    vehicle_id: vehicle, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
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
    vehicle_id: vehicle, supplier_id: supplier, station_type: "external", fueled_at: "2026-07-10T12:00:00Z",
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
