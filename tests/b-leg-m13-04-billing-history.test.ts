import test from "node:test";
import assert from "node:assert/strict";
import { projectHistoricalBillingRecord } from "../src/modules/reports/billing/billing-history.adapter.js";

test("histórico desconhecido fica fora da soma e exige revisão", () => {
  assert.deepEqual(projectHistoricalBillingRecord({ sourceTable: "veiculos_itens", payload: {}, recordClass: "historical", periodState: "historical" }), { kind: "pending_review" });
});

const vehicle = {
  sourceSystem: "legacy", sourceTable: "veiculos", schemaVersion: "veiculos@2",
  recordClass: "historical", periodState: "historical",
  payload: { ve_id: "27", ve_empresa: "2", ve_apagado: "N", ve_data_pagto: "2026-01-04" },
};

const item = {
  sourceSystem: "legacy", sourceTable: "veiculos_itens", schemaVersion: "veiculos_itens@1",
  recordClass: "historical", periodState: "historical",
  payload: {
    vei_id_veic: "27", vei_empresa: "2", vei_apagado: "N", vei_selecionado: "N",
    vei_quant_cobrada: 3, vei_valunit: "1.00", vei_valtotal: "3.00",
    vei_descricao: "Guarda", vei_tipo_cobranca: "Por Hora",
  },
};

test("histórico usa total armazenado, mantém marca de seleção e exige vínculo na empresa", () => {
  assert.deepEqual(projectHistoricalBillingRecord(item, vehicle), {
    kind: "included", paymentDate: "2026-01-04", amount: "3.00", unitAmount: "1.00",
    quantity: "3", description: "Guarda", chargeType: "Por Hora", selected: false,
  });
  assert.deepEqual(projectHistoricalBillingRecord(item, {
    ...vehicle, payload: { ...vehicle.payload, ve_empresa: "3" },
  }), { kind: "pending_review" });
  for (const total of [null, "3.01"]) {
    assert.deepEqual(projectHistoricalBillingRecord({
      ...item, payload: { ...item.payload, vei_valtotal: total },
    }, vehicle), { kind: "pending_review" });
  }
  assert.deepEqual(projectHistoricalBillingRecord({
    ...item, payload: { ...item.payload, vei_apagado: "S" },
  }, vehicle), { kind: "excluded" });
});

test("histórico indeterminado e classe de teste ficam contados para conferência", () => {
  assert.deepEqual(projectHistoricalBillingRecord({ ...item, periodState: "undetermined" }, vehicle), { kind: "pending_review" });
  assert.deepEqual(projectHistoricalBillingRecord({ ...item, recordClass: "test" }, vehicle), { kind: "pending_review" });
});

test("decimais JSON preservam o valor do legado com duas casas", () => {
  assert.deepEqual(projectHistoricalBillingRecord({
    ...item, payload: { ...item.payload, vei_valunit: 0.2, vei_valtotal: 0.6 },
  }, vehicle), {
    kind: "included", paymentDate: "2026-01-04", amount: "0.60", unitAmount: "0.20",
    quantity: "3", description: "Guarda", chargeType: "Por Hora", selected: false,
  });
});

test("item da carga M03 chega em centavos inteiros e sai em reais, sem multiplicar por cem", () => {
  const inCents = (unit: unknown, total: unknown) => projectHistoricalBillingRecord({
    ...item, amountsInCents: true, payload: { ...item.payload, vei_valunit: unit, vei_valtotal: total },
  }, vehicle);
  const included = inCents("100", "300");
  assert.equal(included.kind === "included" && included.amount, "3.00");
  assert.equal(included.kind === "included" && included.unitAmount, "1.00");
  // Escrita em reais num item que se diz em centavos não é adivinhada: vai para conferência.
  assert.deepEqual(inCents("1.00", "3.00"), { kind: "pending_review" });
  assert.deepEqual(inCents(100, 300), { kind: "pending_review" });
});
