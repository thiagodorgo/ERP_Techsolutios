import assert from "node:assert/strict";
import test from "node:test";

import {
  planLegacyM02Inspections,
  type LegacyInspectionSourceRow,
} from "../src/modules/legacy-import/importers/m02.js";

// ── T-01: de-para das seis tabelas, S/N/A, km, época, E/S, vazio preservado ──

test("B-LEG-M02-15a T-01: de-para das seis tabelas com S/N/A, km, época, E/S, vazio preservado", () => {
  // vistoria1 (CAR) — entrada, km 12345, data 15/03/2022
  const carRows: LegacyInspectionSourceRow[] = [
    {
      vi_id: 1,
      vi_es: "E",
      vi_data: "15/03/2022",
      vi_km: "12345",
      vev_id_veiculo: 100,
      vi_empresa: 1,
      vi_item1: "S",
      vi_item2: "N",
      vi_item3: "A",
      vi_farol_d: "S",
      vi_farol_e: "N",
      vi_lanterna_d: "",
      vi_lanterna_e: "A",
      vi_parabrisa: "S",
    },
  ];

  const plan = planLegacyM02Inspections("vistoria1", carRows);
  assert.equal(plan.planned.length, 1);
  assert.equal(plan.held.length, 0);

  const insp = plan.planned[0]!;
  assert.equal(insp.sourceTable, "vistoria1");
  assert.equal(insp.sourceKey, "1");
  assert.equal(insp.vehicleKind, "CAR");
  assert.equal(insp.direction, "E");
  assert.equal(insp.epoch, "y2022");
  assert.ok(insp.businessDate instanceof Date);
  assert.equal(insp.km, 12345);

  // S/N/A dos itens
  const itemValues = insp.items.map((i) => `${i.componentLabel}=${i.value}`);
  assert.ok(itemValues.includes("vi_item1=S"));
  assert.ok(itemValues.includes("vi_item2=N"));
  assert.ok(itemValues.includes("vi_item3=A"));
  assert.ok(itemValues.includes("vi_farol_d=S"));
  assert.ok(itemValues.includes("vi_farol_e=N"));
  assert.ok(itemValues.includes("vi_lanterna_e=A"));

  // Coluna vazia (vi_lanterna_d="") NÃO vira item — é preservada como ausência
  const hasLanternaD = insp.items.some((i) => i.componentLabel === "vi_lanterna_d");
  assert.equal(hasLanternaD, false, "coluna vazia não vira item (preservada como ausência)");
});

// Todas as 6 tabelas produzem vehicle_kind correto
test("B-LEG-M02-15a T-01: vehicle_kind deduzido da tabela de origem", () => {
  const base: LegacyInspectionSourceRow = { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "0" };

  const cases: [string, string][] = [
    ["vistoria1", "CAR"],
    ["vistoriacarro", "CAR"],
    ["vistoriamoto", "MOTORCYCLE"],
    ["vistoriaveiculo", "UNKNOWN"],
    ["vistoriacaminhao", "TRUCK"],
    ["vistoriacarreta", "TRAILER"],
  ];

  for (const [table, expected] of cases) {
    const plan = planLegacyM02Inspections(table, [{ ...base, vi_id: 1 }]);
    assert.equal(plan.planned.length, 1);
    assert.equal(plan.planned[0]!.vehicleKind, expected, `${table} → ${expected}`);
  }
});

// Épocas
test("B-LEG-M02-15a T-01: épocas mapeadas corretamente", () => {
  const base: LegacyInspectionSourceRow = { vi_id: 1, vi_es: "E", vi_km: "0" };

  const epochCases: [string | null | undefined, string][] = [
    ["01/01/2019", "pre_2020"],
    ["31/12/2020", "y2020"],
    ["15/06/2021", "y2021"],
    ["01/01/2022", "y2022"],
    ["31/12/2023", "y2023"],
    ["15/03/2024", "y2024"],
    ["01/12/2025", "y2025"],
    [null, "undetermined"],
    [undefined, "undetermined"],
    ["", "undetermined"],
  ];

  for (const [data, expected] of epochCases) {
    const plan = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 1, vi_data: data as string | null | undefined }]);
    if (expected === "undetermined") {
      // Data nula ou vazia → espera
      assert.equal(plan.planned.length, 0, `data=${data} → held`);
      assert.equal(plan.held.length, 1);
      assert.equal(plan.held[0]!.reason, "invalid_epoch");
    } else {
      assert.equal(plan.planned.length, 1, `data=${data} → planned`);
      assert.equal(plan.planned[0]!.epoch, expected, `data=${data} → ${expected}`);
    }
  }
});

// Km
test("B-LEG-M02-15a T-01: km parseado e inválido vai para espera", () => {
  const base: LegacyInspectionSourceRow = { vi_id: 1, vi_es: "E", vi_data: "01/01/2023" };

  // Km válido
  const p1 = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 1, vi_km: "50000" }]);
  assert.equal(p1.planned.length, 1);
  assert.equal(p1.planned[0]!.km, 50000);

  // Km nulo (aceitável)
  const p2 = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 2, vi_km: null }]);
  assert.equal(p2.planned.length, 1);
  assert.equal(p2.planned[0]!.km, null);

  // Km vazio (aceitável)
  const p3 = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 3, vi_km: "" }]);
  assert.equal(p3.planned.length, 1);
  assert.equal(p3.planned[0]!.km, null);

  // Km inválido → espera
  const p4 = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 4, vi_km: "abc" }]);
  assert.equal(p4.planned.length, 0);
  assert.equal(p4.held.length, 1);
  assert.equal(p4.held[0]!.reason, "invalid_km");

  // Km negativo → espera
  const p5 = planLegacyM02Inspections("vistoria1", [{ ...base, vi_id: 5, vi_km: "-100" }]);
  assert.equal(p5.planned.length, 0);
  assert.equal(p5.held.length, 1);
  assert.equal(p5.held[0]!.reason, "invalid_km");
});

// ── T-02: moto deslocada, vev_es vazia, órfão/ambiguidade e sentido ausente → espera ──

test("B-LEG-M02-15a T-02: sentido vazio → espera, sem inferência", () => {
  const rows: LegacyInspectionSourceRow[] = [
    { vi_id: 1, vi_es: "", vi_data: "01/01/2023", vi_km: "1000" },
    { vi_id: 2, vi_es: null, vi_data: "01/01/2023", vi_km: "2000" },
  ];

  const plan = planLegacyM02Inspections("vistoria1", rows);
  assert.equal(plan.planned.length, 0, "nenhuma vistoria projetada com sentido vazio");
  assert.equal(plan.held.length, 2);
  assert.ok(plan.held.every((h) => h.reason === "empty_direction"));
});

test("B-LEG-M02-15a T-02: moto deslocada e vehicle_kind UNKNOWN não são descartados", () => {
  const rows: LegacyInspectionSourceRow[] = [
    { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "5000" },
  ];

  // Moto
  const motoPlan = planLegacyM02Inspections("vistoriamoto", rows);
  assert.equal(motoPlan.planned.length, 1);
  assert.equal(motoPlan.planned[0]!.vehicleKind, "MOTORCYCLE");

  // Tipo desconhecido (vistoriaveiculo)
  const unkPlan = planLegacyM02Inspections("vistoriaveiculo", rows);
  assert.equal(unkPlan.planned.length, 1);
  assert.equal(unkPlan.planned[0]!.vehicleKind, "UNKNOWN");
});

test("B-LEG-M02-15a T-02: tabela desconhecida lança erro", () => {
  assert.throws(
    () => planLegacyM02Inspections("tabela_inexistente", [{ vi_id: 1, vi_es: "E" }]),
    /legacy_m02_unknown_table/,
  );
});

test("B-LEG-M02-15a T-02: source_key vazia lança erro", () => {
  assert.throws(
    () => planLegacyM02Inspections("vistoria1", [{ vi_id: "", vi_es: "E" }]),
    /legacy_m02_source_key_missing/,
  );
});

// Partição: nenhuma linha descartada
test("B-LEG-M02-15a T-01/T-02: partição fecha — planejadas + held = total de linhas", () => {
  const rows: LegacyInspectionSourceRow[] = [
    { vi_id: 1, vi_es: "E", vi_data: "01/01/2023", vi_km: "1000", vi_item1: "S" },
    { vi_id: 2, vi_es: "S", vi_data: "15/06/2023", vi_km: "2000", vi_item1: "N" },
    { vi_id: 3, vi_es: "", vi_data: "01/01/2023", vi_km: "3000" },  // held: empty_direction
    { vi_id: 4, vi_es: "E", vi_data: "abc", vi_km: "4000" },         // held: invalid_epoch
    { vi_id: 5, vi_es: "E", vi_data: "01/01/2023", vi_km: "abc" },   // held: invalid_km
  ];

  const plan = planLegacyM02Inspections("vistoria1", rows);
  assert.equal(plan.planned.length + plan.held.length, rows.length, "total fecha");
  assert.equal(plan.planned.length, 2);
  assert.equal(plan.held.length, 3);
});
