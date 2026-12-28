import assert from "node:assert/strict";
import test from "node:test";
import { cases } from "../../tests/helpers/d1n-menu-cases.js";
import { computeHiddenNavPaths } from "../src/layouts/appSidebarNav.js";
import { buildCommandDestinations } from "../src/components/command-palette/logic.js";

test("matriz de papéis e concessões na sidebar e busca", () => {
  for (const { roles, permissions, path, expected, context } of cases()) {
    const hidden = computeHiddenNavPaths([{ path }], [path], permissions, roles);
    const search = buildCommandDestinations(["Administrador"], (p) => permissions.includes(p), roles);
    assert.equal(!hidden.has(path), expected, `sidebar ${context}`);
    assert.equal(search.some((item) => item.path === path), expected, `busca ${context}`);
  }
});
