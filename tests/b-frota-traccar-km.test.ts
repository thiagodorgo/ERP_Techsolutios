// B-FROTA-TRACCAR-KM (frente P) — regras puras de resolução do odômetro de frota, em memória.
// T-03 (CA-03) e T-06 (CA-06). A telemetria só participa com vehicles E telemetry ligados; o km
// manual é soberano e a sugestão só pré-preenche. Nenhuma dependência de banco aqui.
import assert from "node:assert/strict";
import test from "node:test";

import { FuelLogService } from "../src/modules/fuel-logs/fuel-log.service.js";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import type { FuelLogActorContext } from "../src/modules/fuel-logs/fuel-log.types.js";
import { MaintenanceOrderService } from "../src/modules/maintenance-orders/maintenance-order.service.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";
import {
  resolveFleetEffectiveOdometer,
  resolveFleetEffectiveOdometerByVehicle,
  resolveFleetOdometerSuggestion,
  type TraccarOdometerSample,
} from "../src/modules/maintenance-orders/maintenance-order.fleet-odometer.js";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VEHICLE_ID = "33333333-3333-4333-8333-333333333333";
const YARD_ID = "44444444-4444-4444-8444-444444444444";
const ACTOR = { tenantId: TENANT_ID, userId: USER_ID, roles: [], permissions: [] };
const OPERATOR = { id: USER_ID, tenantId: TENANT_ID, yardId: YARD_ID };
const VEHICLE = { id: VEHICLE_ID, tenantId: TENANT_ID, baseYardId: YARD_ID };
const resolveFuelVehicle = async (actor: FuelLogActorContext, id: string) =>
  id === VEHICLE.id && actor.tenantId === VEHICLE.tenantId &&
  OPERATOR.tenantId === VEHICLE.tenantId && OPERATOR.yardId === VEHICLE.baseYardId;

const SAMPLE: TraccarOdometerSample = {
  vehicleId: "v-1",
  odometerMeters: 12_000_000n, // 12.000 km
  totalDistanceMeters: null,
  occurredAt: new Date("2026-12-15T10:00:00.000Z"),
};

function harness(modules: readonly string[], manualOdometer: number | undefined) {
  let calls = 0;
  return {
    calls: () => calls,
    deps: {
      enabledModulesForTenant: async () => modules,
      listTraccarOdometerSamples: async () => {
        calls += 1;
        return [SAMPLE];
      },
      manualOdometer,
    },
  };
}

test("[CA-03] sugestão exige vehicles AND telemetry", async () => {
  for (const modules of [["vehicles"], ["telemetry"], []]) {
    const h = harness(modules, undefined);
    const suggestion = await resolveFleetOdometerSuggestion("v-1", h.deps);
    assert.equal(h.calls(), 0, `telemetria não pode ser lida com módulos ${JSON.stringify(modules)}`);
    assert.equal(suggestion, null, `sem manual e sem telemetria, sugestão é nula para ${JSON.stringify(modules)}`);
  }

  const both = harness(["vehicles", "telemetry"], undefined);
  const suggestion = await resolveFleetOdometerSuggestion("v-1", both.deps);
  assert.equal(both.calls(), 1, "com os dois módulos ligados a telemetria é lida uma vez");
  assert.deepEqual(suggestion, {
    suggestedOdometer: 12000,
    source: "traccar",
    recordedAt: SAMPLE.occurredAt,
  });
});

test("[CA-06] km manual funciona com telemetry desligado e não é sobrescrito", async () => {
  assert.equal(resolveFleetEffectiveOdometer(5000, 12000), 5000, "manual digitado vence a sugestão");
  assert.equal(resolveFleetEffectiveOdometer(undefined, 12000), 12000, "sem manual, a sugestão pré-preenche");
  assert.equal(resolveFleetEffectiveOdometer(undefined, undefined), undefined);

  const onlyVehicles = harness(["vehicles"], 5000);
  const suggestion = await resolveFleetOdometerSuggestion("v-1", onlyVehicles.deps);
  assert.equal(onlyVehicles.calls(), 0, "telemetria desligada não é lida");
  assert.deepEqual(suggestion, {
    suggestedOdometer: 5000,
    source: "maintenance_order",
    recordedAt: null,
  });
});

test("[CA-06] FuelLog e MaintenanceOrder preservam manual sem telemetria e recusam regressivo contra Traccar", async () => {
  const traccarMaximum = async () => 12000;
  const fuelRepository = new InMemoryFuelLogRepository();
  const fuelReferences = {
    resolveVehicle: resolveFuelVehicle,
    isActiveOperator: async (actor, id) => actor.tenantId === OPERATOR.tenantId && id === OPERATOR.id,
    maxTraccarOdometer: traccarMaximum,
  };
  const fuel = new FuelLogService(fuelRepository, fuelReferences);
  await assert.rejects(
    () => fuel.create(ACTOR, { vehicle_id: VEHICLE_ID, operator_id: OPERATOR.id, liters: 10, total_value: 50, odometer: 5000 }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 422,
  );

  const maintenanceRepository = new InMemoryMaintenanceOrderRepository();
  const maintenance = new MaintenanceOrderService(maintenanceRepository, {
    resolveVehicle: async (_actor: unknown, id: string) => id === VEHICLE_ID,
    enabledModulesForTenant: async () => ["vehicles", "telemetry"],
    listTraccarOdometerSamples: async () => [SAMPLE],
  });
  await assert.rejects(
    () => maintenance.create(ACTOR, { vehicle_id: VEHICLE_ID, type: "preventiva", description: "Revisão", budget_due_date: "2027-02-20", supplier: "Oficina de teste", odometer: 5000 }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 422,
  );

  const manualOnlyReferences = {
    resolveVehicle: resolveFuelVehicle,
    isActiveOperator: async (actor, id) => actor.tenantId === OPERATOR.tenantId && id === OPERATOR.id,
    maxTraccarOdometer: async () => undefined,
  };
  const manualFuelRepository = new InMemoryFuelLogRepository();
  const fuelWithoutTelemetry = new FuelLogService(manualFuelRepository, manualOnlyReferences);
  const accepted = await fuelWithoutTelemetry.create(ACTOR, {
    vehicle_id: VEHICLE_ID,
    operator_id: OPERATOR.id,
    liters: 10,
    total_value: 50,
    odometer: 5000,
  });
  assert.equal(accepted.fuelLog.odometer, 5000, "sem amostra Traccar o manual continua válido");
  const fuelWithTelemetry = new FuelLogService(manualFuelRepository, fuelReferences);
  await assert.rejects(
    () => fuelWithTelemetry.update(ACTOR, accepted.fuelLog.id, { odometer: 5000 }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 422,
  );

  const maintenanceManualRepository = new InMemoryMaintenanceOrderRepository();
  const maintenanceWithoutTelemetry = new MaintenanceOrderService(maintenanceManualRepository, {
    resolveVehicle: async (_actor: unknown, id: string) => id === VEHICLE_ID,
    enabledModulesForTenant: async () => ["vehicles"],
  });
  const acceptedMaintenance = await maintenanceWithoutTelemetry.create(ACTOR, {
    vehicle_id: VEHICLE_ID,
    type: "preventiva",
    description: "Revisão manual",
    budget_due_date: "2027-02-20", supplier: "Oficina de teste",
    odometer: 5000,
  });
  const maintenanceWithTelemetry = new MaintenanceOrderService(maintenanceManualRepository, {
    enabledModulesForTenant: async () => ["vehicles", "telemetry"],
    listTraccarOdometerSamples: async () => [SAMPLE],
  });
  await assert.rejects(
    () => maintenanceWithTelemetry.update(ACTOR, acceptedMaintenance.id, { odometer: 5000 }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 422,
  );
});

test("[CA-06] editar abastecimento antigo sem telemetria preserva o odômetro manual", async () => {
  const repository = new InMemoryFuelLogRepository();
  const service = new FuelLogService(repository, {
    resolveVehicle: resolveFuelVehicle,
    isActiveOperator: async (actor, id) => actor.tenantId === OPERATOR.tenantId && id === OPERATOR.id,
    maxTraccarOdometer: async () => undefined,
  });
  const older = await service.create(ACTOR, {
    vehicle_id: VEHICLE_ID,
    operator_id: OPERATOR.id,
    liters: 10,
    total_value: 50,
    odometer: 5000,
  });
  await service.create(ACTOR, {
    vehicle_id: VEHICLE_ID,
    operator_id: OPERATOR.id,
    liters: 10,
    total_value: 60,
    odometer: 6000,
  });

  const updated = await service.update(ACTOR, older.fuelLog.id, {
    odometer: 5000,
    total_value: 55,
  });

  assert.equal(updated.fuelLog.odometer, 5000);
  assert.equal(updated.fuelLog.totalValue, 55);
});

test("[CA-03/CA-07] alerta ignora Traccar quando um módulo está desligado", async () => {
  for (const enabledModules of [["vehicles"], ["telemetry"], []]) {
    let reads = 0;
    const result = await resolveFleetEffectiveOdometerByVehicle(["v-1"], {
      enabledModulesForTenant: async () => enabledModules,
      manualOdometerByVehicle: async () => new Map([["v-1", 5000]]),
      listTenantTraccarOdometerSamples: async () => {
        reads += 1;
        return [SAMPLE];
      },
    });
    assert.equal(reads, 0);
    assert.equal(result.get("v-1"), 5000);
  }
});
