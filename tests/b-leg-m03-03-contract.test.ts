// B-LEG-M03-03b -- T-42: teste do contrato M03 (versoes, chaves 006 e 012, codigos de erro, idempotencia).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";
import {
  M03_CONTRACT_VERSION,
  M03_FLOW_CONTRACTS,
  M03_INTERNAL_ERROR_RESPONSE,
  M03_POWER_PERMISSIONS,
  M03_SCREEN_PERMISSIONS,
} from "../src/modules/charging/m03-access.contract.js";
import { PERMISSION_CATALOG } from "../src/modules/core-saas/permissions/catalog.js";

test("T-42: versao do contrato M03 eh m03_access@2026-12-05.b-leg-m03-03b", () => {
  assert.equal(M03_CONTRACT_VERSION, "m03_access@2026-12-05.b-leg-m03-03b");
});

test("T-42: permissoes de poder e tela estao no catalogo fechado", () => {
  for (const permission of [...Object.values(M03_POWER_PERMISSIONS), ...Object.values(M03_SCREEN_PERMISSIONS)]) {
    assert.ok(PERMISSION_CATALOG.includes(permission), permission);
  }
});

test("T-42: fluxo 012 (projecao) esta ativo com codigos de erro e idempotencia resource_state", () => {
  const flow012 = M03_FLOW_CONTRACTS["012" as keyof typeof M03_FLOW_CONTRACTS];
  assert.ok(flow012);
  assert.equal(flow012.implementation, "active");
  assert.ok(flow012.errorCodes.includes("process_not_found"));
  assert.ok(flow012.errorCodes.includes("as_of_in_past"));
  assert.equal(flow012.idempotency, "resource_state");
});

test("T-42: fluxo 006 (entrada) esta planejado com codigos de erro", () => {
  const flow006 = M03_FLOW_CONTRACTS["006" as keyof typeof M03_FLOW_CONTRACTS];
  assert.ok(flow006);
  assert.equal(flow006.implementation, "planned");
  assert.ok(flow006.errorCodes.includes("no_charge_items"));
  assert.ok(flow006.errorCodes.includes("exemption_with_items"));
  assert.ok(flow006.errorCodes.includes("quantity_below_allowance"));
  assert.ok(flow006.errorCodes.includes("daily_item_is_engine_only"));
  assert.equal(flow006.idempotency, "tenant_actor_client_action");
});

test("T-42: contrato cobre 006, 012, 013, 015, 017-023, 025 e 034", () => {
  const expected = ["006", "012", "013", "015", "017", "018", "019", "020", "021", "022", "023", "025", "034"];
  assert.deepEqual(Object.keys(M03_FLOW_CONTRACTS).sort(), [...expected].sort());
  for (const [flow, contract] of Object.entries(M03_FLOW_CONTRACTS)) {
    assert.ok(contract.errorCodes.length > 0, flow);
    assert.match(contract.idempotency, /^(resource_state|tenant_actor_client_action|provider_event)$/, flow);
  }
});

test("T-42: M03_INTERNAL_ERROR_RESPONSE eh 403 permission_required", () => {
  assert.equal(M03_INTERNAL_ERROR_RESPONSE.status, 403);
  assert.equal(M03_INTERNAL_ERROR_RESPONSE.code, "FORBIDDEN");
  assert.equal(M03_INTERNAL_ERROR_RESPONSE.reason, "permission_required");
});