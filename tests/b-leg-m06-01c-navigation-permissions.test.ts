import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  getGovernedNavigationPaths,
  getMenuForCurrentUser,
} from "../src/modules/navigation/navigation.service.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";

const AUCTIONS_PATH = "/patios/leiloes";
const AUCTIONS_SCREEN = "screen:patios.auctions";
const AUCTIONS_READ = "impound:read";

function menuPaths(permissions: readonly string[]): string[] {
  return getMenuForCurrentUser({
    userId: "user-navigation-test",
    tenantId: "tenant-navigation-test",
    roles: ["manager"],
    permissions,
    enabledModules: ["patios"],
  }).map((item) => item.path);
}

// B-LEG-M06-01 01c-R (D-DONO-1512-GESTOR-VE-LEILOES): o menu do servidor volta a impound:read puro.
test("B-LEG-M06-01 01c-R · o menu governado mostra Leilões por impound:read (sem exigir chave de tela)", () => {
  assert.equal(menuPaths([AUCTIONS_READ]).includes(AUCTIONS_PATH), true, "impound:read libera");
  assert.equal(menuPaths([]).includes(AUCTIONS_PATH), false, "sem permissões some");
  assert.equal(menuPaths([AUCTIONS_SCREEN]).includes(AUCTIONS_PATH), false, "só a chave de tela NÃO libera");
});

// O registry não exclui papéis ERP por requiredScreenPermissions e mantém actionPermissions separado da visibilidade.
test("B-LEG-M06-01 01c-R · o registry de Leilões não exige chave de tela e conserva actionPermissions separado", () => {
  const item = NAVIGATION_REGISTRY.find((entry) => entry.path === AUCTIONS_PATH);
  assert.ok(item, "entrada patios.auctions existe no registry");

  assert.equal(item.requiredPermissions.includes(AUCTIONS_READ), true, "a entrada exige impound:read");
  assert.equal(item.requiredPermissions.length, 1, "impound:read é o ÚNICO poder de entrada");
  assert.equal(item.requiredScreenPermissions, undefined, "sem requiredScreenPermissions (papel ERP não é excluído)");

  assert.ok(item.actionPermissions, "actionPermissions existe (alvo da suíte backend B-LEG-M06-03)");
  assert.equal(item.actionPermissions.includes("impound:transition"), true, "ações de escrita continuam em actionPermissions");
  assert.equal(item.actionPermissions.includes("auction:manage"), true, "ações de leilão continuam em actionPermissions");
  assert.equal(item.actionPermissions.includes(AUCTIONS_SCREEN), false, "a chave de tela não vira ação");

  assert.equal(getGovernedNavigationPaths().includes(AUCTIONS_PATH), true, "o path continua governado para o esconde-fino do sidebar");
});

// A rota web (App.tsx) e o predicado da Sidebar reusam o MESMO helper alimentado por papéis técnicos.
test("B-LEG-M06-01 01c-R · a rota web usa o predicado canônico (canAccessLeiloes) alimentado por backendRoles", () => {
  const appSource = readFileSync(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const routeStart = appSource.indexOf(`path="${AUCTIONS_PATH}"`);
  assert.notEqual(routeStart, -1, "rota de Leilões existe");
  const nextRoute = appSource.indexOf("<Route", routeStart);
  const routeSource = appSource.slice(routeStart, nextRoute === -1 ? undefined : nextRoute);
  assert.notEqual(routeSource.indexOf("LeiloesRouteGuard"), -1, "a rota usa o guard do predicado único");

  const sidebarSource = readFileSync(new URL("../frontend/src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  assert.notEqual(sidebarSource.indexOf('"impound:read"'), -1, "a Sidebar conhece a leitura");
  assert.notEqual(sidebarSource.indexOf('"screen:patios.auctions"'), -1, "a Sidebar conhece a chave de tela");
  assert.notEqual(sidebarSource.indexOf('startsWith("legacy_")'), -1, "o predicado distingue perfis legacy_ por papel técnico");
});