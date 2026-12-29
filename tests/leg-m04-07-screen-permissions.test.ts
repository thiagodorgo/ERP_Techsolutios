import assert from "node:assert/strict";
import test from "node:test";

import { SCREEN_ACCESS_CATALOG, screenMatchesPath } from "../src/modules/navigation/screen-access.registry.js";

function titleScreens(path: string): readonly string[] {
  return SCREEN_ACCESS_CATALOG.filter((screen) =>
    (screen.id === "finance.receivables" || screen.id === "finance.payables") && screenMatchesPath(screen, path),
  ).map((screen) => screen.id);
}

test("T-07A-01: 07a distingue receber de pagar no contexto explícito de tela", () => {
  assert.deepEqual(titleScreens("/finance?aba=rec"), ["finance.receivables"]);
  assert.deepEqual(titleScreens("/finance?aba=pag"), ["finance.payables"]);
});

test("T-07A-03: 07a não autoriza subtela pelo valor arbitrário da query", () => {
  assert.deepEqual(titleScreens("/finance?filtro=aba%3Drec"), []);
  assert.deepEqual(titleScreens("/finance?aba=rec&aba=pag"), []);
  assert.deepEqual(titleScreens("/finance?aba=inexistente"), []);
  assert.deepEqual(titleScreens("/finance?aba=rec?aba=pag"), []);
  assert.deepEqual(titleScreens("/finance?aba=rec&filtro=pag"), ["finance.receivables"]);
});
