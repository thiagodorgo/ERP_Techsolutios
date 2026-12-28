import assert from "node:assert/strict";
import test from "node:test";

import { selectLegacyImportYardTables } from "../src/modules/legacy-import/legacy-import-yard-selection.js";

const yard7 = Object.freeze({ pa_id: "07", pa_apagado: "S" });
const yard8 = Object.freeze({ pa_id: 8 });
const vehicle7 = Object.freeze({ ve_id: "0101", ve_patio: 7 });
const vehicle8 = Object.freeze({ ve_id: 202, ve_patio: "08" });
const vehicles = Object.freeze([vehicle7, vehicle8]);

test("C-18: seleciona pátio e usuário com chave direta, preservando entrada e manifesto", () => {
  const user7 = Object.freeze({ us_id: 11, us_patio: " 007 " });
  const users = Object.freeze([
    user7,
    { us_id: 12, us_patio: 8 },
    { us_id: 13, us_patio: "00", us_setor: 7 },
    { us_id: 14, us_setor: 7 },
    { us_id: 15, us_patio: "7,8" },
  ]);
  const patios = Object.freeze([yard7, yard8]);
  const tables = Object.freeze([
    Object.freeze({ name: "patios", keyColumns: ["pa_id"], rows: patios }),
    Object.freeze({ name: "usuarios", keyColumns: ["us_id"], rows: users }),
  ]);
  const manifest = Object.freeze({ patios: 2, usuarios: 5 });
  const input = Object.freeze({ targetYardLegacyId: " ００７ ", tables, manifest });

  const selected = selectLegacyImportYardTables(input);

  assert.deepEqual(selected, [
    { name: "patios", keyColumns: ["pa_id"], rows: [yard7] },
    { name: "usuarios", keyColumns: ["us_id"], rows: [user7] },
  ]);
  assert.strictEqual(selected[0].rows[0], yard7);
  assert.strictEqual(input.tables[0].rows, patios);
  assert.strictEqual(input.tables[1].rows, users);
  assert.deepEqual(input.manifest, { patios: 2, usuarios: 5 });
});

test("C-18: usa as chaves do contrato M03 e conserva a ordem das tabelas pedidas", () => {
  const extra7 = { vea_id: 1, vea_id_veic: 101 };
  const cost7 = { vc_id: 3, vc_id_veic: " 00101 " };
  const item7 = { vei_id: 4, vei_id_veic: "101" };
  const tariff7 = { pap_id: 9, pap_patio: "07" };
  const selected = selectLegacyImportYardTables({
    targetYardLegacyId: 7,
    tables: [
      { name: "veiculos_adicional", rows: [extra7, { vea_id: 2, vea_id_veic: 202 }] },
      { name: "veiculos", rows: vehicles },
      { name: "veiculos_custo", rows: [cost7, { vc_id: 5, vc_id_veic: 202 }] },
      { name: "veiculos_itens", rows: [item7, { vei_id: 6, vei_id_veic: 202 }, { vei_id: 7, vei_id_veic: 303 }] },
      { name: "patios_planilha", rows: [tariff7, { pap_id: 10, pap_patio: 8 }] },
    ],
  });

  assert.deepEqual(selected, [
    { name: "veiculos_adicional", rows: [extra7] },
    { name: "veiculos", rows: [vehicle7] },
    { name: "veiculos_custo", rows: [cost7] },
    { name: "veiculos_itens", rows: [item7] },
    { name: "patios_planilha", rows: [tariff7] },
  ]);
});

test("C-18: consulta veiculos como referência sem acrescentar a tabela ao lote", () => {
  const item = { vei_id: 1, vei_id_veic: "0101" };
  const tables = [{ name: "veiculos_itens", rows: [item, { vei_id: 2, vei_id_veic: 202 }] }];

  assert.deepEqual(selectLegacyImportYardTables({ targetYardLegacyId: 7n, tables, vehicleReferenceRows: vehicles }), [
    { name: "veiculos_itens", rows: [item] },
  ]);
  assert.throws(
    () => selectLegacyImportYardTables({ targetYardLegacyId: 7, tables }),
    { message: "legacy_import_yard_reference_required:veiculos" },
  );
});

test("C-18: recusa referência de veículo ambígua após normalizar a chave", () => {
  for (const vehicleReferenceRows of [
    [vehicle7, { ve_id: 101, ve_patio: 8 }],
    [{ ve_id: 101, ve_patio: 8 }, vehicle7],
    [vehicle7, { ve_id: 101, ve_patio: 7 }],
  ]) {
    assert.throws(
      () => selectLegacyImportYardTables({
        targetYardLegacyId: 7,
        tables: [{ name: "veiculos_itens", rows: [{ vei_id: 1, vei_id_veic: "101" }] }],
        vehicleReferenceRows,
      }),
      { message: "legacy_import_yard_key_ambiguous:veiculos" },
    );
  }
});

test("C-18: recusa duas linhas de pátio com a mesma chave alvo normalizada", () => {
  assert.throws(
    () => selectLegacyImportYardTables({
      targetYardLegacyId: 7,
      tables: [{ name: "patios", rows: [yard7, { pa_id: 7 }] }],
    }),
    { message: "legacy_import_yard_key_ambiguous:patios" },
  );
});

test("C-18: recusa tabela sem relação antes de consultar linhas de qualquer tabela", () => {
  for (const name of ["contas", "tabela_sem_contrato", "constructor"]) {
    const knownTable = {
      name: "patios",
      get rows(): never { throw new Error("leitura prematura"); },
    };
    assert.throws(
      () => selectLegacyImportYardTables({
        targetYardLegacyId: 7,
        tables: [knownTable, { name, rows: [] }],
      }),
      { message: `legacy_import_yard_table_unsupported:${name}` },
    );
  }
});

test("C-18: recusa alvo sem chave de pátio positiva e inequívoca", () => {
  for (const targetYardLegacyId of ["00", "", "7,8", "7.0", -7, 7.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => selectLegacyImportYardTables({ targetYardLegacyId, tables: [] }),
      { message: "legacy_import_yard_target_invalid" },
    );
  }
});
