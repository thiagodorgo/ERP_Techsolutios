import assert from "node:assert/strict";
import test from "node:test";

import { buildSidebarNav, canAccessLeiloes, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";

const AUCTIONS_PATH = "/patios/leiloes";
const AUCTIONS_SCREEN = "screen:patios.auctions";
const AUCTIONS_READ = "impound:read";

// O MESMO helper que a rota (App.tsx → LeiloesRouteGuard) usa: comprova a paridade predica-a-predicado.
function sidebarPaths(permissions: readonly string[], backendRoles?: readonly string[]): string[] {
  const hidden = computeHiddenNavPaths([], [], permissions, backendRoles);
  return buildSidebarNav(["Gestor Operacional"], hidden)
    .flatMap((group) => group.items)
    .map((item) => item.path);
}

test("B-LEG-M06-01 01c-R · as quatro bordas do predicado canônico de Leilões", () => {
  // ERP + impound:read sem chave de tela VÊ (entra por impound:read).
  assert.equal(canAccessLeiloes([AUCTIONS_READ], ["manager"]), true);
  assert.equal(canAccessLeiloes([AUCTIONS_READ], []), true);
  // legado + impound:read sem chave de tela NÃO vê.
  assert.equal(canAccessLeiloes([AUCTIONS_READ], ["legacy_yard_supervisor"]), false);
  // chave de tela sem impound:read NÃO vê (ERP e legado).
  assert.equal(canAccessLeiloes([AUCTIONS_SCREEN], ["manager"]), false);
  assert.equal(canAccessLeiloes([AUCTIONS_SCREEN], ["legacy_yard_supervisor"]), false);
  assert.equal(canAccessLeiloes([], ["manager"]), false);
  // legado com as duas VÊ.
  assert.equal(canAccessLeiloes([AUCTIONS_READ, AUCTIONS_SCREEN], ["legacy_yard_supervisor"]), true);
});

test("B-LEG-M06-01 01c-R · o mesmo helper governa a Sidebar (fallback) e a rota", () => {
  // ERP + leitura sem chave de tela: a Sidebar libera Leilões.
  assert.equal(sidebarPaths([AUCTIONS_READ], ["manager"]).includes(AUCTIONS_PATH), true);
  // legado + leitura sem chave de tela: a Sidebar oculta Leilões.
  assert.equal(sidebarPaths([AUCTIONS_READ], ["legacy_yard_supervisor"]).includes(AUCTIONS_PATH), false);
  // legado com as duas: a Sidebar libera.
  assert.equal(
    sidebarPaths([AUCTIONS_READ, AUCTIONS_SCREEN], ["legacy_yard_supervisor"]).includes(AUCTIONS_PATH),
    true,
  );
  // chave de tela sem leitura: a Sidebar oculta.
  assert.equal(sidebarPaths([AUCTIONS_SCREEN], ["manager"]).includes(AUCTIONS_PATH), false);
  assert.equal(sidebarPaths([], ["manager"]).includes(AUCTIONS_PATH), false);
});