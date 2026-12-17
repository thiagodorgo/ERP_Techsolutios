// B-FROTA-TRACCAR-KM (frente P) — regras puras de resolução do odômetro de frota, em memória.
// T-03 (CA-03) e T-06 (CA-06). A telemetria só participa com vehicles E telemetry ligados; o km
// manual é soberano e a sugestão só pré-preenche. Nenhuma dependência de banco aqui.
import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveFleetEffectiveOdometer,
  resolveFleetEffectiveOdometerByVehicle,
  resolveFleetOdometerSuggestion,
  type TraccarOdometerSample,
} from "../src/modules/maintenance-orders/maintenance-order.fleet-odometer.js";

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
