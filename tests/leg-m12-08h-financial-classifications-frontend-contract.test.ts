import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";

const PATH = "/cadastros/historicos-bancarios";
const SCREEN_PERMISSION = "screen:registry.financialClassifications";
const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("[CA-01] menu, caminho e guard duplo trancados por permissão", async () => {
  const entry = NAVIGATION_REGISTRY.find((item) => item.id === "registry.financialClassifications");
  assert.ok(entry);
  assert.equal(entry.path, PATH);
  assert.deepEqual(entry.requiredPermissions, ["financial_categories:read"]);
  assert.deepEqual(entry.requiredScreenPermissions, [SCREEN_PERMISSION]);
  assert.deepEqual(entry.actionPermissions, ["financial_categories:create", "financial_categories:update"]);
  assert.deepEqual(entry.requiredModules, ["finance"]);
  assert.deepEqual(entry.relatedEndpoints, [
    "POST /api/v1/financial-categories",
    "PATCH /api/v1/financial-categories/:financialCategoryId",
  ]);

  const [app, menu, tenantNavigation, legacyCatalog] = await Promise.all([
    read("frontend/src/App.tsx"),
    read("frontend/src/layouts/appSidebarNav.ts"),
    read("frontend/src/navigation/tenantNavigation.ts"),
    read("src/modules/core-saas/permissions/legacy-access.catalog.ts"),
  ]);
  const menuPublishesPath = /path:\s*["']\/cadastros\/historicos-bancarios["']/.test(menu);
  const appRegistersPath = /path\s*=\s*["']\/cadastros\/historicos-bancarios["']/.test(app);
  assert.equal(
    menuPublishesPath,
    appRegistersPath,
    "o menu só pode publicar Históricos Bancários quando App.tsx registrar a rota",
  );
  assert.match(tenantNavigation, /tenant-registry-financial-classifications[\s\S]*financial_categories:read/);
  assert.match(legacyCatalog, /screen:registry\.financialInstitutions",\s*"screen:registry\.financialClassifications"/);
});
