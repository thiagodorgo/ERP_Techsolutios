import assert from "node:assert/strict";
import test from "node:test";
import { resolvePermissionsForRoles, type Role } from "../../src/modules/core-saas/permissions/catalog.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../../src/modules/navigation/screen-access.registry.js";
import { CANONICAL_MODULE_KEYS } from "../../src/modules/platform/platform-modules.service.js";
import { buildCommandDestinations } from "../src/components/command-palette/logic.js";

// Fica na web porque a busca usa o menu lateral, e o job do servidor não instala os pacotes da web.
const simulations: readonly [string, Role, string, string, string][] = [
  ["operador de pátio + financeiro", "legacy_yard_operator", "Gestor Operacional", "financial_entries:read", "/finance"],
  ["operador de pátio + cheques", "legacy_yard_operator", "Gestor Operacional", "cheques:read", "/finance/cheques"],
  ["operador de escritório + financeiro", "operator", "Operador", "financial_entries:read", "/finance"],
  ["campo + usuários", "field_dispatcher", "Operação de Campo", "users.read", "/users"],
  ["financeiro + pátios", "finance", "Financeiro", "yard:read", "/patios/patios"],
  ["estoque + OS", "inventory", "Estoque", "work_orders:read", "/work-orders"],
  ["administrador + cotação", "tenant_admin", "Administrador", "service_quotes:read", "/operations/quotes"],
];
for (const [label, role, uiRole, action, path] of simulations) {
  test(`T-MENU · ${label}: menu e busca respeitam a liberação`, () => {
    const permissions = composeEffectiveScreenPermissions([...resolvePermissionsForRoles([role]), action], CANONICAL_MODULE_KEYS);
    const menu = getMenuForCurrentUser({ userId: "person", tenantId: "tenant", roles: [role], permissions, enabledModules: CANONICAL_MODULE_KEYS, organizationWide: true });
    const session = { backendRoles: [role], permissions, menu: { items: menu, governedPaths: getGovernedNavigationPaths(), enabledModules: CANONICAL_MODULE_KEYS, allowedScreenIds: SCREEN_ACCESS_CATALOG.map(({ id }) => id), hasMetadata: true } };
    const destinations = buildCommandDestinations([uiRole], (key) => permissions.includes(key), session);
    assert.ok(destinations.some((item) => item.path === path), `${label}: ${path}`);
  });
}
