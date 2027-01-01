import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { SCREEN_ACCESS_CATALOG, deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";

const sessionsPath = "/controle/usuarios/sessoes";

function sessionsVisible(permissions: readonly string[]) {
  return getMenuForCurrentUser({
    userId: "menu-reader",
    tenantId: "menu-organization",
    roles: ["manager"],
    permissions,
    enabledModules: [],
  }).some((item) => item.path === sessionsPath);
}

test("T-PREG-01: Sessões fica oculta ao gestor sem sessions:read", () => {
  assert.equal(ROLE_PERMISSIONS.manager.includes("sessions:read"), false);
  assert.equal(sessionsVisible(ROLE_PERMISSIONS.manager), false);
});

test("T-PREG-02: Sessões respeita a concessão efetiva, inclusive sua retirada", () => {
  assert.equal(sessionsVisible(["sessions:read"]), true);
  assert.equal(sessionsVisible([]), false);
  assert.equal(sessionsVisible(["sessions:revoke"]), false);
});

test("T-PREG-03: Estoque exige inventory_items:read, inclusive para o técnico de campo", () => {
  const visible = (permissions: readonly string[]) => getMenuForCurrentUser({
    userId: "menu-reader",
    tenantId: "menu-organization",
    roles: ["field_technician"],
    permissions,
    enabledModules: ["inventory"],
  }).some((item) => item.path === "/inventory");

  assert.equal(visible(ROLE_PERMISSIONS.field_technician), false);
  assert.equal(visible(["inventory_items:read"]), true);
  assert.equal(visible(["inventory_items:create"]), false);
});

test("T-PREG-06: ocultar o menu preserva os metadados e padrões de tela da base", () => {
  for (const id of ["inventory.items", "tenant.userSessions"]) {
    assert.deepEqual(SCREEN_ACCESS_CATALOG.find((entry) => entry.id === id)?.actionPermissions, [], id);
  }
  assert.equal(deriveScreenPermissions([], ["inventory"]).includes("screen:inventory.items"), true);
  assert.equal(deriveScreenPermissions(["inventory_items:read"], ["inventory"]).includes("screen:inventory.items"), true);
});
