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

test("B-LEG-M09-07 usa somente tokens para cores novas", async () => {
  const files = await Promise.all([
    read("frontend/src/modules/fleet/reboques/pages/ReboquesPage.tsx"),
    read("frontend/src/modules/fleet/reboques/components/ReboqueFormModal.tsx"),
  ]);
  assert.doesNotMatch(files.join("\n"), /#[0-9a-f]{3,8}\b/i);
});