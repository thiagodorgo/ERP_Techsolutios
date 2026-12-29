import assert from "node:assert/strict";
import test from "node:test";

import { ADMIN_EXPLICIT_GRANTS, isAdminPermissionAllowedForRole, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";

// B-LEG-M05-10 (F1) — a tela Repasse abre para os quatro perfis que já leem o repasse, e para mais ninguém.
const SCREEN = "screen:finance.payouts";
const PATH = "/finance/repasses";
const WHO = ["auditor", "finance", "manager", "tenant_admin"];
const ROLES = Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[];
const holders = (key: string) => ROLES.filter((role) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(key)).sort();

test("T-F1-01: a chave da tela nasce para quem lê o repasse, nunca para a plataforma", () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(SCREEN));
  assert.deepEqual([holders(SCREEN), holders("payouts:read")], [WHO, WHO]);
  assert.deepEqual(ADMIN_EXPLICIT_GRANTS.filter((grant) => grant.permission === SCREEN).map((grant) => [...grant.roles]), [["tenant_admin"]]);
  assert.deepEqual((["super_admin", "platform_admin", "tenant_admin"] as const).filter((role) => isAdminPermissionAllowedForRole(role, SCREEN)), ["tenant_admin"]);
});

test("T-F1-01: o menu oferece a tela só com a chave, a leitura e o módulo Financeiro", () => {
  const offers = (roles: string[], permissions: readonly string[], enabledModules = ["finance"]) =>
    getMenuForCurrentUser({ userId: "u", tenantId: "t", roles, permissions, enabledModules } as Parameters<typeof getMenuForCurrentUser>[0]).some((item) => item.path === PATH);
  assert.deepEqual(ROLES.filter((role) => offers([role], ROLE_PERMISSIONS[role])).sort(), WHO);
  assert.equal(offers(["finance"], ROLE_PERMISSIONS.finance, ["patios"]), false, "sem o módulo Financeiro");
  assert.equal(offers(["finance"], ["payouts:read"]), false, "sem a chave da tela");
  assert.equal(offers(["finance"], [SCREEN]), false, "sem a leitura");
  // A chave não nasce sozinha de quem só tem a leitura: tirar a tela de alguém tira mesmo.
  assert.equal(deriveScreenPermissions(["payouts:read"], ["finance"]).includes(SCREEN), false);
});
