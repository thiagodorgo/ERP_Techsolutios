// B-LEG-M01-12a — reconciliação do contrato `m01_load@1` sobre fixture fictícia (T-04 e T-05 do relatório).
// Chama o motor real do M14 (`reconcileLegacySnapshot`): é nele que as mutações M-01/M-02 do plano mordem.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildM01KeySnapshot,
  compileM01StatusMap,
  decideM01VehicleRow,
  M01_SOURCE_TABLES,
  M01_STATUS_CSV_HEADER,
  M01LoadContractError,
  m01VehicleKeys,
  parseM01DeclaredValueCents,
  parseM01Delimited,
  reconcileM01Load,
  type M01DeclaredValueRecord,
  type M01DimensionRecord,
  type M01TableKeys,
  type M01VehicleDecision,
  type M01VehicleRow,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LegacyReconciliationError, reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";

type Fixture = {
  readonly batchId: string;
  readonly actorTenantId: string;
  readonly ceiling: string;
  readonly yards: Record<string, string>;
  readonly testYards: string[];
  readonly branches: Record<string, string>;
  readonly vehicles: (M01VehicleRow & { readonly yardKey: string | null })[];
  readonly tables: Record<string, M01TableKeys>;
  readonly declaredValues: { readonly sourceKey: string; readonly vehicleKey: string; readonly value: string | null }[];
};

const fx = JSON.parse(readFileSync("tests/fixtures/legacy-m01/m01-sintetico.json", "utf8")) as Fixture;
const statusMap = compileM01StatusMap(parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER));

function decisions(): M01VehicleDecision[] {
  return fx.vehicles.map((vehicle) => decideM01VehicleRow(vehicle, {
    actorTenantId: fx.actorTenantId,
    statusMap,
    yardMap: new Map(Object.entries(fx.yards)),
    testYardKeys: new Set(fx.testYards),
    branchMap: new Map(Object.entries(fx.branches)),
    ceiling: fx.ceiling,
  }));
}

function tables(): Record<string, M01TableKeys> {
  return { ...structuredClone(fx.tables), veiculos: m01VehicleKeys(fx.vehicles.map((vehicle) => vehicle.sourceKey), decisions()) };
}

function sourceDimensions(): M01DimensionRecord[] {
  const byKey = new Map(decisions().map((decision) => [decision.sourceKey, decision]));
  return fx.vehicles.map((vehicle) => {
    const decision = byKey.get(vehicle.sourceKey)!;
    return {
      sourceKey: vehicle.sourceKey,
      statusCode: vehicle.status === null || vehicle.status === undefined || String(vehicle.status).trim() === ""
        ? null : String(vehicle.status).trim(),
      yardKey: vehicle.yardKey ?? null,
      destination: decision.kind === "hold" && decision.recordClass === "test" ? "test" : decision.kind,
    };
  });
}

function declaredValues(): M01DeclaredValueRecord[] {
  const vehicles = new Map(fx.vehicles.map((vehicle) => [vehicle.sourceKey, vehicle]));
  const byKey = new Map(decisions().map((decision) => [decision.sourceKey, decision]));
  return fx.declaredValues.map((row) => {
    const vehicle = vehicles.get(row.vehicleKey)!;
    return {
      sourceKey: row.sourceKey,
      statusCode: vehicle.status === null || vehicle.status === undefined ? null : String(vehicle.status),
      yardKey: vehicle.yardKey ?? null,
      held: byKey.get(row.vehicleKey)!.kind === "hold",
      value: parseM01DeclaredValueCents(row.value),
    };
  });
}

function reconcile(overrides: {
  readonly tables?: Record<string, M01TableKeys>;
  readonly targetVehicles?: M01DimensionRecord[];
  readonly targetDeclaredValues?: M01DeclaredValueRecord[];
} = {}) {
  return reconcileM01Load({
    keySnapshot: buildM01KeySnapshot(fx.batchId, overrides.tables ?? tables()),
    sourceVehicles: sourceDimensions(),
    targetVehicles: overrides.targetVehicles ?? sourceDimensions(),
    sourceDeclaredValues: declaredValues(),
    targetDeclaredValues: overrides.targetDeclaredValues ?? declaredValues(),
  });
}

test("T-04 base: as 18 tabelas fecham por chave, situação, pátio e destino, e a soma declarada fecha em centavos", () => {
  const report = reconcile();
  assert.equal(report.status, "ready");
  assert.deepEqual(report.blockers, []);
  assert.deepEqual(report.keys.blockers, []);
  assert.equal(report.keys.counts.tables.length, 18);
  assert.equal(report.keys.counts.closedTables, 18);
  assert.deepEqual(report.keys.counts.tables.map((table) => table.sourceTable), Object.keys(M01_SOURCE_TABLES).sort());
  const veiculos = report.keys.counts.tables.find((table) => table.sourceTable === "veiculos")!;
  assert.equal(veiculos.sourceCount, fx.vehicles.length);
  assert.equal(veiculos.preservedCount + veiculos.heldCount, fx.vehicles.length);
  assert.ok(veiculos.heldCount > 0, "a fixture tem espera");
  const nullStatus = report.dimensions.find((dimension) => dimension.axis === "status" && dimension.ref === "nulo")!;
  assert.deepEqual([nullStatus.sourceCount, nullStatus.targetCount], [2, 2], "situação nula e vazia caem no mesmo eixo");
  assert.ok(report.dimensions.some((dimension) => dimension.axis === "destination" && dimension.ref === "test"));
  const valid = report.declaredValue.filter((group) => group.valueClass === "valid");
  assert.equal(valid.reduce((total, group) => total + BigInt(group.sourceCents), 0n), 1_500_050n);
  // O R$ 0,01 é do veículo com saída registrada e situação aberta: vai à espera (ve_status@2) e segue somado lá.
  const held = report.declaredValue.filter((group) => group.valueClass === "held");
  assert.equal(held.reduce((total, group) => total + BigInt(group.sourceCents), 0n), 10_001n);
  assert.deepEqual([...new Set(report.declaredValue.map((group) => group.valueClass))].sort(), ["absent", "held", "invalid", "valid"]);
});

test("T-04 chave ausente: status blocked com COUNT_UNEXPLAINED do motor M14", () => {
  const changed = tables();
  changed.veiculos = { ...changed.veiculos!, preservedKeys: changed.veiculos!.preservedKeys.filter((key) => key !== "V-05-N") };
  const direct = reconcileLegacySnapshot(buildM01KeySnapshot(fx.batchId, changed));
  assert.equal(direct.status, "blocked");
  assert.ok(direct.blockers.some((blocker) => blocker.code === "COUNT_UNEXPLAINED" && blocker.dimension === "counts.veiculos"));
  const report = reconcile({ tables: changed });
  assert.equal(report.status, "blocked");
  assert.ok(report.keys.blockers.some((blocker) => blocker.code === "COUNT_UNEXPLAINED"));
});

test("T-04 chave em dois destinos: o motor M14 recusa a entrada", () => {
  const changed = tables();
  changed.patios = { ...changed.patios!, heldKeys: [...changed.patios!.heldKeys, "PA-1"] };
  assert.throws(
    () => reconcileLegacySnapshot(buildM01KeySnapshot(fx.batchId, changed)),
    (error: unknown) => error instanceof LegacyReconciliationError && /key_in_multiple_destinations:patios/.test(error.message),
  );
  assert.throws(() => reconcile({ tables: changed }), LegacyReconciliationError);
});

test("T-04 um centavo a menos na soma do valor declarado bloqueia, sem tolerância", () => {
  const target = declaredValues().map((record) => (record.sourceKey === "VEV-1"
    ? { ...record, value: { bucket: "valid" as const, cents: (BigInt(record.value.cents!) - 1n).toString() } }
    : record));
  const report = reconcile({ targetDeclaredValues: target });
  assert.equal(report.status, "blocked");
  const blocker = report.blockers.find((item) => item.code === "DECLARED_VALUE_UNEXPLAINED");
  assert.ok(blocker);
  assert.equal(blocker.differenceCents, "1");
  assert.equal(parseM01DeclaredValueCents("15000.5").cents, "1500050");
  assert.deepEqual(parseM01DeclaredValueCents("1.234"), { bucket: "invalid", cents: null });
  assert.deepEqual(parseM01DeclaredValueCents(""), { bucket: "absent", cents: null });
});

test("T-04 um veículo arquivado em outro pátio, situação ou destino bloqueia por dimensão", () => {
  const moved = sourceDimensions().map((record) => (record.sourceKey === "V-PATIO-2" ? { ...record, yardKey: "P-FIC-1" } : record));
  const report = reconcile({ targetVehicles: moved });
  assert.equal(report.status, "blocked");
  assert.equal(report.blockers.filter((blocker) => blocker.code === "DIMENSION_UNEXPLAINED" && blocker.dimension.startsWith("yard.")).length, 2);
  const unheld = sourceDimensions().map((record) => (record.sourceKey === "V-21-N" ? { ...record, destination: "history" as const } : record));
  assert.ok(reconcile({ targetVehicles: unheld }).blockers.some((blocker) => blocker.dimension === "destination.hold"));
  assert.throws(() => buildM01KeySnapshot(fx.batchId, { ...tables(), veiculos_extra: tables().veiculos! }), M01LoadContractError);
});

test("T-05 relatório serializado é agregado: sem chave de origem, pátio, organização, placa, documento ou segredo", () => {
  const serialized = JSON.stringify(reconcile());
  for (const forbidden of [fx.actorTenantId, "P-FIC-1", "P-FIC-2", "P-FIC-TESTE", "E-FIC-1", "V-05-N", "VEV-1", "PA-TESTE", "yard-ref-ficticio-1"]) {
    assert.ok(!serialized.includes(forbidden), `vazou ${forbidden}`);
  }
  assert.doesNotMatch(serialized, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(serialized, /base64|bucket|storage_key|https?:\/\//i);
  assert.match(serialized, /sha256:[0-9a-f]{24}/);
});
