import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("B-LEG-M09-07 liga a tela, o menu e a permissão própria", async () => {
  const [app, menu, nav, page] = await Promise.all([
    read("frontend/src/App.tsx"),
    read("frontend/src/layouts/appSidebarNav.ts"),
    read("frontend/src/navigation/tenantNavigation.ts"),
    read("frontend/src/modules/fleet/reboques/pages/ReboquesPage.tsx"),
  ]);
  assert.match(app, /path="\/cadastros\/reboques"/);
  assert.match(app, /PermissionGuard permissions=\{\["provider_vehicles:read"\]\}/);
  assert.match(app, /PermissionGuard permissions=\{\["screen:registry\.providerVehicles"\]\}/);
  assert.match(menu, /Reboques.*\/cadastros\/reboques/);
  assert.match(nav, /tenant-registry-provider-vehicles/);
  assert.match(await read("src/modules/navigation/navigation.registry.ts"), /screen:registry\.providerVehicles/);
  assert.match(page, /Acesso não permitido/);
});

test("B-LEG-M09-07 classifica leitura, criação e edição na catraca da tela", async () => {
  const registry = await read("src/modules/navigation/navigation.registry.ts");
  const entry = registry.slice(registry.indexOf('id: "registry.providerVehicles"'), registry.indexOf('id: "registry.teams"'));

  assert.match(entry, /actionPermissions:\s*\[\s*"provider_vehicles:read",\s*"provider_vehicles:create",\s*"provider_vehicles:update",?\s*\]/);
});

test("B-LEG-M09-07 mostra KPIs clicáveis, validade do GET único e affordances corretas", async () => {
  const [page, modal] = await Promise.all([
    read("frontend/src/modules/fleet/reboques/pages/ReboquesPage.tsx"),
    read("frontend/src/modules/fleet/reboques/components/ReboqueFormModal.tsx"),
  ]);

  assert.match(page, /\bKpiStatCard\b/);
  // 4 blocos do cadastro + 1 laço que desenha os 4 blocos de validade (B-FECHA-BOLETO-TRANSPORTE, F5a).
  assert.equal(page.match(/<KpiStatCard\b/g)?.length, 5);
  assert.match(page, /summaryFilter === "active"[\s\S]*onClick=/);
  assert.match(page, /\bgetReboque\b/);
  assert.match(page, /label="Autorizado até"/);
  assert.match(page, /<Pencil size=\{14\}/);
  assert.match(page, /const canSearch = canRead && can\("screen:registry\.providerVehicles"\) && Boolean\(activeContext\) && !listLoading && !listError;/);
  assert.match(page, /usePaletteSource\(canSearch \? paletteSource : null\)/);
  assert.match(page, /setFoundId\(item\.id\);\s*dense\.setSearch\(""\);\s*void toggleDetail\(item, true\);/);
  assert.doesNotMatch(page, /placeholder="Buscar reboques…"/);
  assert.match(modal, /reboque\?\.authorizedUntil/);
});

test("B-LEG-M09-07 usa somente tokens para cores novas", async () => {
  const files = await Promise.all([
    read("frontend/src/modules/fleet/reboques/pages/ReboquesPage.tsx"),
    read("frontend/src/modules/fleet/reboques/components/ReboqueFormModal.tsx"),
  ]);
  assert.doesNotMatch(files.join("\n"), /#[0-9a-f]{3,8}\b/i);
});
