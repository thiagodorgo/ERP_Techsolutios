import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyLegacyVehicleItem,
  classifyLegacyVehicleItems,
  type LegacyVehicleItemCatalogEntry,
  type LegacyVehicleItemRow,
} from "../src/modules/legacy-import/importers/m04-vehicle-items.js";

function base(overrides: Partial<LegacyVehicleItemRow> = {}): LegacyVehicleItemRow {
  return {
    vei_id: "1",
    vei_tipo_cobranca: "Diária",
    vei_descricao: "Diária do veículo",
    vei_item: "9",
    vei_id_planilha_setor: "30",
    vei_id_veic: "100",
    vei_inicio: "2026-11-01",
    vei_final: "2026-11-03",
    vei_valtotal: "300.00",
    vei_quant_cobrada: "3",
    ...overrides,
  };
}

/** Catálogo da organização recebido pela função (itens_planilha), com o item 40 ativo. */
function catalog(entries: Array<Partial<LegacyVehicleItemCatalogEntry>> = []): LegacyVehicleItemCatalogEntry[] {
  return [{ it_id: "40", it_apagado: "N" }, ...entries.map((entry) => ({ it_id: "40", it_apagado: "N", ...entry }))];
}

test("Diária com período comprovado classifica DAILY", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base()), { kind: "DAILY" });
});

test("Diária sem período final/inicial vai para a espera, nunca adivinha a diária", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_final: null })), { kind: null, kindReason: "daily_without_period" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_inicio: "" })), { kind: null, kindReason: "daily_without_period" });
});

test("Unitária, Por KM Rodado e Por Hora são REMOVAL com descrição e item no catálogo", () => {
  for (const tipo of ["Unitária", "Por KM Rodado", "Por Hora"]) {
    assert.deepEqual(classifyLegacyVehicleItem(base({
      vei_tipo_cobranca: tipo, vei_descricao: "Remoção", vei_item: "40", vei_id_planilha_setor: "30",
    }), catalog()), { kind: "REMOVAL" }, tipo);
  }
});

test("Remoção sem item do catálogo ou sem setor da planilha vai para a espera", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Unitária", vei_item: null }), catalog()),
    { kind: null, kindReason: "missing_catalog_item" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Por KM Rodado", vei_id_planilha_setor: " " }), catalog()),
    { kind: null, kindReason: "missing_sector_sheet" });
});

test("Por Valor é ADDITIONAL mesmo com o id de item igual ao da diária (id não classifica)", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Por Valor", vei_item: "9", vei_valtotal: "164.00" })),
    { kind: "ADDITIONAL" });
});

test("tipo de cobrança vazio vai para a espera com motivo — não se adivinha", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: null })), { kind: null, kindReason: "empty_billing_type" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "   " })), { kind: null, kindReason: "empty_billing_type" });
});

test("G1: tipo vazio vai SEMPRE para a espera, mesmo com total ou quantidade negativos", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: null, vei_valtotal: "-0.01" })),
    { kind: null, kindReason: "empty_billing_type" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "", vei_quant_cobrada: "-1" })),
    { kind: null, kindReason: "empty_billing_type" });
});

test("G2: remoção sem descrição comprovada vai para a espera — nada de texto solto", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Por Hora", vei_descricao: null }), catalog()),
    { kind: null, kindReason: "missing_description" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Por Hora", vei_descricao: "   " }), catalog()),
    { kind: null, kindReason: "missing_description" });
});

test("G2: remoção com item fora do catálogo recebido (ou sem catálogo) vai para a espera", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Unitária", vei_item: "999999" }), catalog()),
    { kind: null, kindReason: "missing_catalog_item" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Unitária", vei_item: "40" }), []),
    { kind: null, kindReason: "missing_catalog_item" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Unitária", vei_item: "40" }),
      [{ it_id: "40", it_apagado: "S" }]),
    { kind: null, kindReason: "missing_catalog_item" });
});

test("tipo fora do vocabulário do legado é espera, nunca uma cobrança", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Desconhecido" })), { kind: null, kindReason: "unknown_billing_type" });
});

test("linha sem veículo (órfã) vai para a espera em qualquer tipo", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_id_veic: null })), { kind: null, kindReason: "missing_vehicle" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_tipo_cobranca: "Por Valor", vei_id_veic: null })), { kind: null, kindReason: "missing_vehicle" });
});

test("saldo total negativo (decimal) é ADJUSTMENT — dinheiro em centavos, sem float", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_valtotal: "-273.44" })), { kind: "ADJUSTMENT" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_valtotal: "-0.01" })), { kind: "ADJUSTMENT" });
});

test("quantidade cobrada negativa é ADJUSTMENT; zero e positivas não são", () => {
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_quant_cobrada: "-16", vei_valtotal: "0.00" })), { kind: "ADJUSTMENT" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_valtotal: "0.00" })), { kind: "DAILY" });
  assert.deepEqual(classifyLegacyVehicleItem(base({ vei_valtotal: "-0.00" })), { kind: "DAILY" });
});

test("repetir a carga nunca duplica: o agregado desduplica por vei_id e recusa conflito", () => {
  const rows = [base({ vei_id: "7" }), base({ vei_id: "7" }), base({ vei_id: "8", vei_tipo_cobranca: "Por Valor" })];
  const classified = classifyLegacyVehicleItems(rows);
  assert.equal(classified.length, 2);
  assert.deepEqual(classified.map(({ sourceKey }) => sourceKey), ["7", "8"]);
  assert.deepEqual(classified[0]?.classification, { kind: "DAILY" });
  assert.deepEqual(classified[1]?.classification, { kind: "ADDITIONAL" });

  assert.throws(() => classifyLegacyVehicleItems([base({ vei_id: "7" }), base({ vei_id: "7", vei_tipo_cobranca: "Por Valor" })]),
    /legacy_vehicle_item_conflicting_duplicate/);
  assert.throws(() => classifyLegacyVehicleItems([base({ vei_id: null })]), /legacy_vehicle_item_source_key_required/);
});

test("G3: mesmo id com conteúdo de valor divergente é conflito, nunca descarta a divergência", () => {
  const row = base({ vei_id: "7", vei_tipo_cobranca: "Por Valor", vei_valtotal: "164.00" });
  assert.throws(() => classifyLegacyVehicleItems([row, { ...row, vei_valtotal: "165.00" }]),
    /legacy_vehicle_item_conflicting_duplicate/);
  assert.throws(() => classifyLegacyVehicleItems([row, { ...row, vei_descricao: "Outra" }]),
    /legacy_vehicle_item_conflicting_duplicate/);
});