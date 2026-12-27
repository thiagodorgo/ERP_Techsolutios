import assert from "node:assert/strict";
import test from "node:test";

import { resolveKnownRolePermissions } from "../src/modules/auth/auth-runtime.js";
import { ADMIN_EXPLICIT_GRANTS, isAdminPermissionAllowedForRole, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { deriveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { canReadBillingVehiclesView } from "../src/modules/reports/billing/billing.service.js";

// B-LEG-M13-04 04c (D-DONO-2712-FATURAMENTO-QUEM-VE): a tela Faturamento abre para administrador da organização, gestor,
// financeiro e auditor, e para mais ninguém.
const SCREEN = "screen:reports.billing";
const PATH = "/relatorios/faturamento";
const WHO = ["auditor", "finance", "manager", "tenant_admin"];
const ROLES = Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[];

test("[T-04c-07] a chave existe no catálogo e nasce só para os quatro que o dono nomeou", () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(SCREEN));
  assert.deepEqual(ROLES.filter((role) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(SCREEN)).sort(), WHO);
  assert.deepEqual(ADMIN_EXPLICIT_GRANTS.filter((grant) => grant.permission === SCREEN).map((grant) => [...grant.roles]), [["tenant_admin"]]);
  assert.deepEqual((["super_admin", "platform_admin", "tenant_admin"] as const).filter((role) => isAdminPermissionAllowedForRole(role, SCREEN)), ["tenant_admin"]);
});

test("[T-04c-07b] tela, menu, sessão de login e rota concordam sobre quem entra", () => {
  const derives = (modules: readonly string[]) => ROLES.filter((role) => deriveScreenPermissions(ROLE_PERMISSIONS[role], modules).includes(SCREEN)).sort();
  assert.deepEqual([derives(["finance"]), derives(["patios"]), derives([])], [WHO, [], []]);
  const entry = SCREEN_ACCESS_CATALOG.find((candidate) => candidate.id === "reports.billing");
  assert.deepEqual([entry?.path, entry?.permission, entry?.gatePermissions, entry?.modules, entry?.actionPermissions], [PATH, SCREEN, [SCREEN], ["finance"], [SCREEN]]);
  const offers = (role: keyof typeof ROLE_PERMISSIONS, enabledModules: string[]) =>
    getMenuForCurrentUser({ userId: "u", tenantId: "t", roles: [role], permissions: ROLE_PERMISSIONS[role], enabledModules }).some((item) => item.path === PATH);
  assert.deepEqual(ROLES.filter((role) => offers(role, ["finance"])).sort(), WHO);
  assert.equal(offers("manager", ["patios"]), false, "sem o módulo Financeiro o item não aparece");
  // A web decide pela sessão; a rota, pelo perfil. As duas portas abrem para os mesmos quatro.
  const session = (role: string) => { const keys = resolveKnownRolePermissions([role]); return ["reports:read", "reports:money:read", SCREEN].every((key) => keys.includes(key)); };
  assert.deepEqual(ROLES.filter(session).sort(), WHO);
  assert.deepEqual(ROLES.filter((role) => canReadBillingVehiclesView([role])).sort(), WHO);
});

// O menu do servidor, a busca (Ctrl+K) e a rota da web pedem as mesmas três chaves, no Faturamento e no Estoque em custódia.
for (const [name, screen, path] of [["Faturamento", SCREEN, PATH], ["Estoque em custódia", "screen:reports.stock", "/relatorios/estoque"]] as const) {
  test(`[G3] ${name}: o menu do servidor não oferece a tela se faltar qualquer uma das três chaves`, () => {
    const keys = ["reports:read", "reports:money:read", screen];
    const offers = (permissions: readonly string[]) =>
      getMenuForCurrentUser({ userId: "u", tenantId: "t", roles: ["manager"], permissions: [...permissions], enabledModules: ["finance"] }).some((item) => item.path === path);
    assert.equal(offers(keys), true);
    for (const missing of keys) assert.equal(offers(keys.filter((key) => key !== missing)), false, `menu sem ${missing}`);
  });
}
