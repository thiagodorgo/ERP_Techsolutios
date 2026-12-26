import assert from "node:assert/strict";

import {
  buildM01KeySnapshot, M01_SOURCE_TABLES, m01VehicleKeys, parseM01DeclaredValueCents, reconcileM01Load,
  type M01DimensionRecord, type M01TableKeys,
} from "../../../src/modules/legacy-import/contracts/m01-load-contract.js";
import { legacyIssueKeyRef } from "../../../src/modules/legacy-import/legacy-import-issues.service.js";
import { additional, inspections } from "./rows.js";
import { sourceSystem, type Load, type Organization, type prepareLoad } from "./world.js";

type Input = Awaited<ReturnType<typeof prepareLoad>>;

export function reconcile(org: Organization, input: Input, saved: Load) {
  const sourceRows: Record<string, readonly Record<string, string | null>[]> = {
    patios: input.localPatios, veiculos: input.rows, veiculos_adicional: additional, vistoria: inspections,
  };
  const tables: Record<string, M01TableKeys> = {};
  for (const [table, key] of Object.entries(M01_SOURCE_TABLES)) {
    tables[table] = {
      sourceKeys: (sourceRows[table] ?? []).map((row) => row[key]!),
      preservedKeys: saved.records.filter((record) => record.source_table === table).map((record) => record.source_key),
      heldKeys: [], structureOnlyKeys: [],
    };
  }
  const vehicleKeys = m01VehicleKeys(tables.veiculos!.sourceKeys, input.decisions);
  const archivedKeys = tables.veiculos!.preservedKeys;
  assert.deepEqual([...archivedKeys].sort(), [...vehicleKeys.sourceKeys].sort());
  tables.veiculos = {
    ...vehicleKeys,
    preservedKeys: archivedKeys.filter((key) => !vehicleKeys.heldKeys.includes(key)),
    heldKeys: archivedKeys.filter((key) => vehicleKeys.heldKeys.includes(key) &&
      saved.issues.some((issue) => issue.source_table === "veiculos" &&
        issue.source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos", key))),
  };
  const keySnapshot = buildM01KeySnapshot(org.batchId, tables);
  const sourceVehicles: M01DimensionRecord[] = input.rows.map((row) => ({
    sourceKey: row.ve_id, statusCode: row.ve_status, yardKey: row.ve_patio,
    destination: row.ve_id === "9" ? "hold" : row.ve_status === "6" ? "history" : "work",
  }));
  const targetVehicles: M01DimensionRecord[] = [];
  for (const record of saved.records.filter((row) => row.source_table === "veiculos")) {
    const sourceKey = record.source_key;
    const payload = record.payload as Record<string, string>;
    const map = saved.maps.find((row) => row.source_table === "veiculos" &&
      row.target_model === "ImpoundProcess" && row.source_key === sourceKey);
    const issue = saved.issues.find((row) => row.source_table === "veiculos" &&
      row.source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos", sourceKey));
    const process = saved.processes.find((row) => row.id === map?.target_id);
    if (process) {
      assert.equal(process.yard_id, org.yards.get(payload.ve_patio!));
      assert.equal(process.profile_id, org.profiles.get(payload.ve_patio!));
    } else {
      assert.ok(issue, "Veículo sem processo precisa de pendência");
    }
    targetVehicles.push({
      sourceKey, statusCode: payload.ve_status!, yardKey: payload.ve_patio!,
      destination: process ? process.status === "CLOSED" ? "history" : "work"
        : issue?.reason === "dependencia_bloqueada:M06" ? "work" : "hold",
    });
  }
  function values(rows: readonly Record<string, unknown>[], dimensions: M01DimensionRecord[]) {
    return rows.map((row) => {
      const vehicle = dimensions.find(({ sourceKey }) => sourceKey === row.vev_id_veiculo);
      assert.ok(vehicle, "Vistoria precisa apontar para veículo preservado");
      return {
        sourceKey: String(row.vev_id), statusCode: vehicle.statusCode, yardKey: vehicle.yardKey,
        held: vehicle.destination === "hold", value: parseM01DeclaredValueCents(row.vev_valor_veiculo),
      };
    });
  }
  const savedInspections = saved.records.filter((row) => row.source_table === "vistoria")
    .map((row) => row.payload as Record<string, unknown>);
  const report = reconcileM01Load({
    keySnapshot, sourceVehicles, targetVehicles,
    sourceDeclaredValues: values(inspections, sourceVehicles),
    targetDeclaredValues: values(savedInspections, targetVehicles),
  });
  assert.equal(report.status, "ready");
  assert.deepEqual(report.blockers, []);
  assert.equal(report.keys.counts.closedTables, 18);
  assert.equal(report.keys.counts.missingKeys, 0);
  assert.equal(report.keys.counts.unexpectedKeys, 0);
  assert.equal(report.declaredValue.reduce((sum, row) => sum + BigInt(row.sourceCents), 0n), 4000n);
  assert.equal(report.declaredValue.reduce((sum, row) => sum + BigInt(row.targetCents), 0n), 4000n);
  return { report, keySnapshot };
}
