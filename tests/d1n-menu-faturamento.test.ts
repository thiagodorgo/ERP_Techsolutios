import assert from "node:assert/strict";
import test from "node:test";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { cases } from "./helpers/d1n-menu-cases.js";

test("matriz de papéis e concessões no menu do servidor", () => {
  for (const { roles, permissions, path, expected, context } of cases()) {
    const menu = getMenuForCurrentUser({ userId: "u", tenantId: "t", roles, permissions, enabledModules: ["finance"] });
    assert.equal(menu.some((item) => item.path === path), expected, `menu ${context}`);
  }
});
