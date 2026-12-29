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
} from "../src/modules/core-saas/permissions/catalog.js";

import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const SCREEN_KEY = "screen:finance.fiscalDocuments";

test("T-P2: catálogo da tela fiscal possui chave, caminho, permissão e rotas vinculadas", () => {
  const screen = SCREEN_ACCESS_CATALOG.find((entry) => entry.id === "finance.fiscalDocuments");
  assert.deepEqual(screen, {
    id: "finance.fiscalDocuments",
    path: "/finance/documentos-fiscais",
    permission: SCREEN_KEY,
    actionPermissions: ["fiscal_documents:read"],
    modules: ["finance"],
    gatePermissions: [SCREEN_KEY],
    relatedEndpoints: ["GET /api/v1/fiscal/documents", "GET /api/v1/fiscal/documents/:id/print", "GET /api/v1/fiscal/documents/daily-summary", "GET /api/v1/fiscal/documents/report"],
  });
  assert.match(SCREEN_ACCESS_CATALOG_VERSION, /^\d{4}-\d{2}-\d{2}\.m01-01$/);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.id)).size, SCREEN_ACCESS_CATALOG.length);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.permission)).size, SCREEN_ACCESS_CATALOG.length);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((entry) => entry.path)).size, SCREEN_ACCESS_CATALOG.length);
  assert.ok(SCREEN_ACCESS_CATALOG.every((entry) => entry.permission === `screen:${entry.id}`));
  assert.ok(PERMISSION_CATALOG.includes("fiscal_documents:read"));
  assert.ok(PERMISSION_CATALOG.includes(SCREEN_KEY));
  assert.ok(ROLE_PERMISSIONS.legacy_consultation.includes(SCREEN_KEY));
  assert.ok(screensForOperation("GET", "/api/v1/fiscal/documents").some((entry) => entry.id === "finance.fiscalDocuments"));
});

test("menu fiscal exige a operação e a chave da tela", () => {
  const action = "fiscal_documents:read";
  const offers = (permissions: string[]) => getMenuForCurrentUser({
    userId: "user", tenantId: "tenant", roles: ["finance"], permissions, enabledModules: ["finance"],
  }).some((item) => item.id === "finance.fiscalDocuments");

  assert.equal(offers([action]), false);
  assert.equal(offers([SCREEN_KEY]), false);
  assert.equal(offers([action, SCREEN_KEY]), true);
});
