import assert from "node:assert/strict";
import test from "node:test";

import { YARD_CHECKLIST_SOURCE_TABLES } from "../src/modules/checklists/yard-checklist.catalog.js";
import { LEGACY_M02_TABLE_SPECS, planLegacyM02Projection } from "../src/modules/legacy-import/importers/m02.js";
import {
  assertM02SliceReconciled,
  reconcileM02InspectionSlice,
  reconcileM02MediaSlice,
} from "../src/modules/legacy-import/importers/m02.reconciliation.js";

test("T04A-01: as seis fontes reconciliam cada coluna do catálogo", () => {
  const plan = planLegacyM02Projection({ snapshotDate: "2026-12-01", tables: LEGACY_M02_TABLE_SPECS.map((source, index) => ({
    name: source.name,
    rows: [{
      ...Object.fromEntries(source.columns.map((column) => [column, null])),
      [source.keyColumn]: String(index + 1),
      [source.vehicleColumn]: "100",
      [source.directionColumn]: "E",
      [source.dateColumn]: "2023-04-10",
      ...(source.timeColumn ? { [source.timeColumn]: "14:30" } : {}),
    }],
  })) });
  const expected = plan.rows.map((row, index) => ({
    sourceTable: row.sourceTable,
    sourceKeyRef: `opaque-${index}`,
    fields: row.payload,
  }));
  const report = reconcileM02InspectionSlice(expected, structuredClone(expected));
  assert.equal(expected.length, 6);
  assert.equal(report.length, YARD_CHECKLIST_SOURCE_TABLES.reduce((sum, source) => sum + source.columns.length, 0));
  assert.ok(report.every((entry) => entry.matched));
  assertM02SliceReconciled(report);
});

test("T04A-02: direção e papel das assinaturas não podem ser trocados", () => {
  const expected = [{ sourceTable: "vistoriacarro", sourceKeyRef: "opaque", fields: {
    vi_es: "E", "run.role": "custody_yard", "signature.vi_assinatura": "inspector", "signature.vi_assinatura_responsavel": "responsible",
  } }];
  const observed = [{ sourceTable: "vistoriacarro", sourceKeyRef: "opaque", fields: {
    vi_es: "S", "run.role": "custody_exit", "signature.vi_assinatura": "responsible", "signature.vi_assinatura_responsavel": "inspector",
  } }];
  const report = reconcileM02InspectionSlice(expected, observed);
  assert.deepEqual(report.filter((entry) => !entry.matched).map((entry) => entry.sourceColumn), [
    "vi_es", "run.role", "signature.vi_assinatura", "signature.vi_assinatura_responsavel",
  ]);
  assert.throws(() => assertM02SliceReconciled(report), (error: Error) => {
    assert.match(error.message, /vistoriacarro:vi_es:opaque/);
    assert.doesNotMatch(error.message, /inspector|responsible|custody_yard|custody_exit/);
    return true;
  });
});

test("T04A-03: scan_failed e pending_review não se tornam stored", () => {
  const expected = [
    { sourceTable: "veiculos_fotos", sourceKeyRef: "same-vehicle", originRef: "piece-1", fields: { status: "scan_failed", "manifest.status": "scan_failed" } },
    { sourceTable: "veiculos_fotos", sourceKeyRef: "same-vehicle", originRef: "piece-2", fields: { status: "pending_review", "manifest.status": "pending_review" } },
    { sourceTable: "veiculos_fotos", sourceKeyRef: "same-vehicle", originRef: "piece-3", fields: { status: "pending_review", "manifest.status": "pending_review" } },
  ];
  const observed = expected.map((piece, index) => index < 2 ? { ...piece, fields: { status: "stored", "manifest.status": "stored" } } : piece);
  const report = reconcileM02MediaSlice(expected, observed);
  assert.equal(report.length, 6);
  assert.equal(report.filter((entry) => !entry.matched).length, 4);
  assert.throws(() => assertM02SliceReconciled(report), /legacy_m02_reconciliation_mismatch/);
});

test("T04A-04: mesma contagem com um valor alterado bloqueia o lote", () => {
  const expected = [{ sourceTable: "vistoria1", sourceKeyRef: "opaque", fields: { vi_obs: "VALOR SINTETICO A", vi_km: 0 } }];
  const observed = [{ sourceTable: "vistoria1", sourceKeyRef: "opaque", fields: { vi_obs: "VALOR SINTETICO B", vi_km: 0 } }];
  const report = reconcileM02InspectionSlice(expected, observed);
  assert.equal(report.length, 2);
  assert.deepEqual(report.filter((entry) => !entry.matched).map((entry) => entry.sourceColumn), ["vi_obs"]);
  assert.throws(() => assertM02SliceReconciled(report), (error: Error) => {
    assert.doesNotMatch(error.message, /VALOR SINTETICO/);
    return true;
  });
});
