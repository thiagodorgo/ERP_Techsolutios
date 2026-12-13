import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildSidebarNav, computeHiddenNavPaths } from "../frontend/src/layouts/appSidebarNav.js";
import {
  getGovernedNavigationPaths,
  getMenuForCurrentUser,
} from "../src/modules/navigation/navigation.service.js";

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

function sidebarPaths(permissions: readonly string[]): string[] {
  const menu = menuPaths(permissions).map((path) => ({ path, status: "implemented" }));
  const hidden = computeHiddenNavPaths(menu, getGovernedNavigationPaths(), permissions);
  return buildSidebarNav(["Gestor Operacional"], hidden)
    .flatMap((group) => group.items)
    .map((item) => item.path);
}

test("B-LEG-M06-01 01c · fallback da Sidebar continua fechado sem o predicado completo", () => {
  const computeWithPermissions = computeHiddenNavPaths as (
    menuItems: readonly { readonly path: string; readonly status?: string }[],
    governedPaths: readonly string[],
    permissions: readonly string[],
  ) => Set<string>;

  const incomplete = computeWithPermissions([], [], [AUCTIONS_READ]);
  assert.equal(incomplete.has(AUCTIONS_PATH), true, "fallback oculta Leilões quando falta a permissão da tela");

  const complete = computeWithPermissions([], [], [AUCTIONS_READ, AUCTIONS_SCREEN]);
  assert.equal(complete.has(AUCTIONS_PATH), false, "fallback mantém Leilões com o predicado completo");
});

test("B-LEG-M06-01 01c · menu governado e Sidebar ocultam Leilões sem o predicado completo do servidor", () => {
  for (const permissions of [[], [AUCTIONS_READ], [AUCTIONS_SCREEN]]) {
    assert.equal(menuPaths(permissions).includes(AUCTIONS_PATH), false, `menu: ${permissions.join(",") || "sem permissões"}`);
    assert.equal(sidebarPaths(permissions).includes(AUCTIONS_PATH), false, `sidebar: ${permissions.join(",") || "sem permissões"}`);
  }

  const complete = [AUCTIONS_SCREEN, AUCTIONS_READ];
  assert.equal(menuPaths(complete).includes(AUCTIONS_PATH), true, "o menu libera com as duas permissões");
  assert.equal(sidebarPaths(complete).includes(AUCTIONS_PATH), true, "a Sidebar libera com as duas permissões");
});

test("B-LEG-M06-01 01c · rota web repete screen:patios.auctions + impound:read do servidor", () => {
  const appSource = readFileSync(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const routeStart = appSource.indexOf(`path="${AUCTIONS_PATH}"`);
  assert.notEqual(routeStart, -1, "rota de Leilões existe");
  const nextRoute = appSource.indexOf("<Route", routeStart);
  const routeSource = appSource.slice(routeStart, nextRoute === -1 ? undefined : nextRoute);

  const screenGuard = routeSource.indexOf(`permissions={["${AUCTIONS_SCREEN}"]}`);
  const readGuard = routeSource.indexOf(`permissions={["${AUCTIONS_READ}"]}`);
  assert.notEqual(screenGuard, -1, "rota exige a permissão da tela");
  assert.notEqual(readGuard, -1, "rota exige a permissão de leitura");
  assert.notEqual(screenGuard, readGuard, "as duas permissões são guardas cumulativas, não alternativas");
});
