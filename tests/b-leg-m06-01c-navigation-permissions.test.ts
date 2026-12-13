import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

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

test("B-LEG-M06-01 01c · menu governado oculta Leilões sem o predicado completo do servidor", () => {
  for (const permissions of [[], [AUCTIONS_READ], [AUCTIONS_SCREEN]]) {
    assert.equal(menuPaths(permissions).includes(AUCTIONS_PATH), false, `menu: ${permissions.join(",") || "sem permissões"}`);
  }

  const complete = [AUCTIONS_SCREEN, AUCTIONS_READ];
  assert.equal(menuPaths(complete).includes(AUCTIONS_PATH), true, "o menu libera com as duas permissões");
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
