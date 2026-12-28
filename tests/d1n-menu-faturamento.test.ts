import assert from "node:assert/strict";
import test from "node:test";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { billingCases, stockCases } from "./helpers/d1n-menu-cases.js";

test("matriz de Faturamento no menu do servidor", () => {
  for (const { roles, permissions, enabledModules, expected, context } of billingCases()) {
    const menu = getMenuForCurrentUser({ userId: "u", tenantId: "t", roles, permissions, enabledModules });
    assert.equal(menu.some((item) => item.path === "/relatorios/faturamento"), expected, context);
  }
});

test("matriz de papéis e concessões de Estoque no menu do servidor", () => {
  for (const { roles, permissions, path, expected, context } of stockCases()) {
    const menu = getMenuForCurrentUser({ userId: "u", tenantId: "t", roles, permissions, enabledModules: ["finance"] });
    assert.equal(menu.some((item) => item.path === path), expected, `menu ${context}`);
  }
});
