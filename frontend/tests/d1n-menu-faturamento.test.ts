import assert from "node:assert/strict";
import test from "node:test";
import { cases } from "../../tests/helpers/d1n-menu-cases.js";
import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav.js";
import { buildCommandDestinations } from "../src/components/command-palette/logic.js";

const labels: Record<string, string> = {
  tenant_admin: "Administrador", manager: "Gestor Operacional", finance: "Financeiro", auditor: "Auditor",
  operator: "Operador Logistico", support: "Supervisor", inventory: "Estoque", field_technician: "Operador Logistico",
  field_dispatcher: "Operação de Campo", viewer: "Auditor", platform_admin: "Super Admin", super_admin: "Super Admin",
  technician: "Operador Logistico",
};

test("matriz de papéis e concessões na sidebar e busca", () => {
  for (const { roles, permissions, path, expected, context } of cases()) {
    const hidden = computeHiddenNavPaths([{ path }], [path], permissions, roles);
    if (path !== "/relatorios/faturamento") {
      const search = buildCommandDestinations(["Administrador"], (p) => permissions.includes(p), roles);
      assert.equal(!hidden.has(path), expected, `sidebar estoque ${context}`);
      assert.equal(search.some((item) => item.path === path), expected, `busca estoque ${context}`);
      continue;
    }
    const frontendRoles = roles.map((role) => labels[role]);
    const sidebar = buildSidebarNav(frontendRoles, hidden, null, [], roles).some((group) => group.items.some((item) => item.path === path));
    const search = buildCommandDestinations(frontendRoles, (p) => permissions.includes(p), roles);
    assert.equal(sidebar, expected, `sidebar ${context}`);
    assert.equal(search.some((item) => item.path === path), expected, `busca ${context}`);
  }
});
