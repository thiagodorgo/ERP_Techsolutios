// B-LEG-M03-03b — T-42 do plano v3 (§9) e A-34: o contrato M03 ganha a chave 012 ATIVA (memória de cálculo com pago e
// saldo do servidor e a simulação por data, R-8 e R-9) e a versão nova. A chave 006 (entrada com itens) é da fatia 03c
// e NÃO entra aqui; o teste trava isso para a 03c ter de mudar este arquivo junto (§8, PERMITIDO da 03c).
import assert from "node:assert/strict";
import test from "node:test";

import {
  M03_CONTRACT_VERSION,
  M03_FLOW_CONTRACTS,
  M03_POWER_PERMISSIONS,
} from "../src/modules/charging/m03-access.contract.js";
import { PERMISSION_CATALOG } from "../src/modules/core-saas/permissions/catalog.js";

test("T-42/A-34: versão do contrato é a posterior às fatias 03c e 09-03b", () => {
  assert.equal(M03_CONTRACT_VERSION, "m03_access@2026-12-12.b-leg-m03-03c");
});

test("contrato M03 — chave 035 aditiva", () => {
  assert.deepEqual(M03_FLOW_CONTRACTS["035"], {
    implementation: "active",
    errorCodes: [
      "no_charge_items", "exemption_with_items", "zero_quantity", "quantity_below_allowance",
      "invalid_unit_amount", "invalid_quantity", "daily_item_is_engine_only", "no_current_tariff",
      "billing_mode_unset", "removal_already_charged", "idempotency_key_reused",
      "entry_composition_already_registered", "entry_composition_missing", "process_not_found",
    ],
    idempotency: "tenant_actor_client_action",
  });
  assert.ok(Object.hasOwn(M03_FLOW_CONTRACTS, "012"));
});

test("T-42/A-34: fluxo 012 ativo, com os códigos do §4.2 e idempotência resource_state", () => {
  assert.deepEqual(M03_FLOW_CONTRACTS["012"], {
    implementation: "active",
    errorCodes: ["process_not_found", "as_of_in_past"],
    idempotency: "resource_state",
  });
});

test("T-42: a simulação usa um poder que já existe no catálogo (nenhuma permissão nova, §5)", () => {
  assert.equal(M03_POWER_PERMISSIONS.project, "charging:project");
  assert.ok(PERMISSION_CATALOG.includes("charging:project"));
});

test("T-42: a entrada 03c entra como 035 na união com a 09-03b (006 continua vazio)", () => {
  assert.equal(Object.hasOwn(M03_FLOW_CONTRACTS, "006"), false);
});
