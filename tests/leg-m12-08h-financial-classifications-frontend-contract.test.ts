import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";

const PATH = "/cadastros/classificacoes-financeiras";
const SCREEN_PERMISSION = "screen:registry.financialClassifications";
const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// Trem de 20/12 (D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO; a chave já era "tela futura do #1001" na
// D-DONO-2012-ADMIN-TELAS-CADASTRO): a chave do #984 abre UMA tela, a do #1001. A escrita de históricos
// bancários segue exigindo a chave; a leitura de financial-categories é compartilhada e fica fora da tela.
test("[CA-01] menu, caminho e guard duplo trancados por permissão", async () => {
  const entries = NAVIGATION_REGISTRY.filter((item) => item.id === "registry.financialClassifications");
  assert.equal(entries.length, 1);
  const entry = entries[0]!;
  assert.equal(entry.path, PATH);
  assert.equal(NAVIGATION_REGISTRY.some((item) => item.path === "/cadastros/historicos-bancarios"), false);
  assert.deepEqual(entry.requiredPermissions, ["cost_centers:read", "financial_categories:read"]);
  assert.deepEqual(entry.requiredScreenPermissions, [SCREEN_PERMISSION]);
  for (const action of ["financial_categories:create", "financial_categories:update"]) {
    assert.ok(entry.actionPermissions?.includes(action), action);
  }
  assert.ok(entry.requiredModules?.includes("finance"));
  const categoryEndpoints = (entry.relatedEndpoints ?? []).filter((endpoint) => endpoint.includes("/financial-categories"));
  assert.deepEqual(categoryEndpoints, [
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
  // A ordem do catálogo legado é a do contrato RBAC (eventos aplicados por nome): na main, o evento de
  // screen:registry.authorityCredentials (b-leg-m14-09zzz, "after" financialInstitutions) aplica depois do
  // b-leg-m12-08b, então a chave da tela fica DEPOIS de financialInstitutions, mas não colada nela.
  const institutionsAt = legacyCatalog.indexOf('"screen:registry.financialInstitutions"');
  const classificationsAt = legacyCatalog.indexOf('"screen:registry.financialClassifications"');
  assert.ok(institutionsAt >= 0 && classificationsAt > institutionsAt, "financialClassifications no catálogo legado, depois de financialInstitutions");
  assert.equal(legacyCatalog.split('"screen:registry.financialClassifications"').length, 2, "chave uma vez só");
});
