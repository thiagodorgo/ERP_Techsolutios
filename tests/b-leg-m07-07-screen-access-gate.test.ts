import assert from "node:assert/strict";
import test from "node:test";

import {
  SCREEN_ACCESS_CATALOG,
  SCREEN_ACCESS_CATALOG_VERSION,
  screensForOperation,
} from "../src/modules/navigation/screen-access.registry.js";
import {
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  listRoleDefinitions,
} from "../src/modules/core-saas/permissions/catalog.js";

const SCREEN_KEY = "screen:finance.fiscalDocuments";

test("T-P2: catálogo da tela fiscal possui chave, caminho e permissão únicos sem rota futura", () => {
  const screen = SCREEN_ACCESS_CATALOG.find((entry) => entry.id === "finance.fiscalDocuments");
  assert.deepEqual(screen, {
    id: "finance.fiscalDocuments",
    path: "/finance/documentos-fiscais",
    permission: SCREEN_KEY,
    actionPermissions: ["fiscal_documents:read"],
    relatedEndpoints: [],
  });
  assert.match(SCREEN_ACCESS_CATALOG_VERSION, /^\d{4}-\d{2}-\d{2}\.m11-03$/);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.id)).size, SCREEN_ACCESS_CATALOG.length);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.permission)).size, SCREEN_ACCESS_CATALOG.length);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.path)).size, SCREEN_ACCESS_CATALOG.length);
  assert.ok(SCREEN_ACCESS_CATALOG.every((entry) => entry.permission === `screen:${entry.id}`));
  assert.ok(PERMISSION_CATALOG.includes("fiscal_documents:read"));
  assert.ok(PERMISSION_CATALOG.includes(SCREEN_KEY));
  assert.ok(ROLE_PERMISSIONS.legacy_consultation.includes(SCREEN_KEY));
  assert.deepEqual(screensForOperation("GET", "/api/v1/fiscal/documents"), []);
});

test("T-P4-b: platform_admin recebe a chave fiscal pelo catálogo sem linha persistida", () => {
  const definition = listRoleDefinitions().find((entry) => entry.role === "platform_admin");
  assert.ok(definition);
  assert.ok(definition.permissions.includes(SCREEN_KEY));
  assert.ok(ROLE_PERMISSIONS.platform_admin.includes(SCREEN_KEY));
});
