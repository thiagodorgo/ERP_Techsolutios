import assert from "node:assert/strict";
import test from "node:test";

import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";

const AUCTIONS_PATH = "/patios/leiloes";
const AUCTIONS_SCREEN = "screen:patios.auctions";
const AUCTIONS_READ = "impound:read";

function sidebarPaths(permissions: readonly string[]): string[] {
  const hidden = computeHiddenNavPaths([], [], permissions);
  return buildSidebarNav(["Gestor Operacional"], hidden)
    .flatMap((group) => group.items)
    .map((item) => item.path);
}

test("B-LEG-M06-01 01c · fallback da Sidebar oculta Leilões sem o predicado completo", () => {
  for (const permissions of [[], [AUCTIONS_READ], [AUCTIONS_SCREEN]]) {
    assert.equal(
      sidebarPaths(permissions).includes(AUCTIONS_PATH),
      false,
      `sidebar: ${permissions.join(",") || "sem permissões"}`,
    );
  }

  assert.equal(
    sidebarPaths([AUCTIONS_READ, AUCTIONS_SCREEN]).includes(AUCTIONS_PATH),
    true,
    "a Sidebar libera Leilões somente com as duas permissões",
  );
});
