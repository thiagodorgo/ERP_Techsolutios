import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS, type Permission } from "../../src/modules/core-saas/permissions/catalog.js";
import { applyFleetProfileDefaults } from "../../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service.js";
import { buildSidebarNav } from "../src/layouts/appSidebarNav.js";

// Fica na web porque o job do servidor não instala os pacotes dela. O menu do servidor está em tests/d01-frotapai.test.ts.
test("T-08 sidebar de produção: Frota aberta após Visão geral, Veículos e localização juntos", () => {
  const auth = { roles: ["tenant_admin" as const], permissions: applyFleetProfileDefaults(ROLE_PERMISSIONS.tenant_admin, ["tenant_admin"]) as Permission[] };
  const menu = getMenuForCurrentUser({ tenantId: "organization-a", roles: auth.roles, permissions: auth.permissions, enabledModules: ["vehicles", "telemetry", "patios", "finance"] });
  const groups = buildSidebarNav(["Administrador"], new Set(), 2, [], { permissions: auth.permissions, backendRoles: auth.roles, menu: { items: menu, governedPaths: menu.map(item => item.path), enabledModules: ["vehicles", "telemetry", "patios", "finance"] } });
  assert.equal(groups[1]?.label, "FROTA");
  assert.equal(groups[1]?.items.find(item => item.path === "/cadastros/viaturas")?.label, "Veículos");
  for (const path of ["/telemetria/quilometragem", "/telemetria/rastreamento", "/fleet/purchase-orders"])
    assert.ok(groups[1]?.items.some(item => item.path === path), path);
  const closed = buildSidebarNav(["Administrador"], new Set(), 2, [], { permissions: [], backendRoles: ["tenant_admin"], menu: { items: [], governedPaths: [], enabledModules: [] } });
  assert.ok(!closed.some(group => group.label === "FROTA"));
});
