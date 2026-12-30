// P-CUTOVER-TELA-SEGUNDA-CHAVE — a tela da virada pede as mesmas chaves que o servidor exige para mostrar o dado dela.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LEGACY_ROLLBACK_PERMISSIONS } from "../src/modules/legacy-import/rollback.routes.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, from);
  return text.slice(start, text.indexOf(to, start));
};

/** Chaves que o servidor confere em `GET /legacy-import/rollback/current`, na ordem da rota. */
const server = [...between(source("src/modules/legacy-import/rollback.routes.ts"), '"/legacy-import/rollback/current"', "handleAsyncRoute")
  .matchAll(/requirePermission\(([^)]+)\)/g)]
  .map(([, key]) => key === "LEGACY_ROLLBACK_PERMISSIONS.read" ? LEGACY_ROLLBACK_PERMISSIONS.read : key!.replaceAll('"', ""));

test("a rota e o cadastro da tela da virada exigem as duas chaves do servidor, cada uma por si", () => {
  assert.deepEqual(server, ["legacy_import:read", "screen:tenant.legacyRollback"]);
  const route = between(source("frontend/src/App.tsx"), 'path="/platform/legacy-cutover"', "<LegacyCutoverPage />");
  // `PermissionGuard` aceita qualquer uma da lista: exigir as duas pede um guarda para cada.
  assert.deepEqual([...route.matchAll(/<PermissionGuard permissions=\{\[([^\]]+)\]\}>/g)].map(([, keys]) => keys!.replaceAll('"', "")), server);
  assert.deepEqual(SCREEN_ACCESS_CATALOG.find(({ id }) => id === "platform.legacyCutover")?.actionPermissions, server);
});
