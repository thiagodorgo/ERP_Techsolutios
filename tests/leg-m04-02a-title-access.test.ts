import assert from "node:assert/strict";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import {
  FINANCIAL_TITLE_ACTIONS,
  allowedTitleDirections,
  canActOnTitle,
  titleGeneralPermission,
  titleSidePermission,
} from "../src/modules/financial-titles/financial-title.access.js";

// B-LEG-M04-02a (T-A3) — a regra ÚNICA de decisão por lado, como função pura. A chave geral
// (financial_titles:*) vale para os dois lados; a chave de lado vale só para o seu; a negação individual
// vigente vence as duas. Direção fora do domínio é recusada (fail-closed).

const DIRECTIONS = ["receivable", "payable"] as const;

test("T-A3: tabela-verdade de canActOnTitle (ação × direção × {geral, lado, negado})", () => {
  for (const action of FINANCIAL_TITLE_ACTIONS) {
    const general = titleGeneralPermission(action);
    for (const direction of DIRECTIONS) {
      const side = titleSidePermission(action, direction)!;
      const other = titleSidePermission(action, direction === "receivable" ? "payable" : "receivable")!;
      const cases: ReadonlyArray<{
        readonly name: string;
        readonly permissions: readonly Permission[];
        readonly denied?: readonly Permission[];
        readonly expected: boolean;
      }> = [
        { name: "sem chave", permissions: [], expected: false },
        { name: "só a geral", permissions: [general], expected: true },
        { name: "só o lado", permissions: [side], expected: true },
        { name: "geral e lado", permissions: [general, side], expected: true },
        { name: "só o outro lado", permissions: [other], expected: false },
        { name: "geral com o lado negado", permissions: [general], denied: [side], expected: false },
        { name: "lado presente e negado", permissions: [side], denied: [side], expected: false },
        { name: "geral presente e negada", permissions: [general], denied: [general], expected: false },
        { name: "geral com o OUTRO lado negado", permissions: [general], denied: [other], expected: true },
      ];
      for (const scenario of cases) {
        assert.equal(
          canActOnTitle({ permissions: scenario.permissions, deniedPermissions: scenario.denied }, action, direction),
          scenario.expected,
          `${action}/${direction}/${scenario.name}`,
        );
      }
    }
  }
});

test("T-A3: o mapa de lados não se inverte e a chave de excluir é própria", () => {
  assert.equal(titleSidePermission("read", "receivable"), "financial_receivables:read");
  assert.equal(titleSidePermission("create", "receivable"), "financial_receivables:create");
  assert.equal(titleSidePermission("update", "receivable"), "financial_receivables:update");
  assert.equal(titleSidePermission("delete", "receivable"), "financial_receivables:delete");
  assert.equal(titleSidePermission("read", "payable"), "financial_payables:read");
  assert.equal(titleSidePermission("create", "payable"), "financial_payables:create");
  assert.equal(titleSidePermission("update", "payable"), "financial_payables:update");
  assert.equal(titleSidePermission("delete", "payable"), "financial_payables:delete");
  assert.equal(titleGeneralPermission("delete"), "financial_titles:delete");
  assert.equal(titleSidePermission("read", "fora-do-dominio"), undefined);
});

test("T-A3: allowedTitleDirections devolve só os lados que o ator pode", () => {
  assert.deepEqual(allowedTitleDirections({ permissions: ["financial_titles:read"] }, "read"), ["receivable", "payable"]);
  assert.deepEqual(allowedTitleDirections({ permissions: ["financial_payables:read"] }, "read"), ["payable"]);
  assert.deepEqual(allowedTitleDirections({ permissions: ["financial_receivables:read"] }, "read"), ["receivable"]);
  assert.deepEqual(
    allowedTitleDirections({ permissions: ["financial_titles:read"], deniedPermissions: ["financial_payables:read"] }, "read"),
    ["receivable"],
  );
  assert.deepEqual(allowedTitleDirections({ permissions: [] }, "read"), []);
  assert.deepEqual(allowedTitleDirections({ permissions: ["financial_payables:create"] }, "create"), ["payable"]);
});

test("T-A3: direção fora do domínio é recusada mesmo com a chave geral", () => {
  assert.equal(canActOnTitle({ permissions: ["financial_titles:read"] }, "read", "fora-do-dominio"), false);
});
