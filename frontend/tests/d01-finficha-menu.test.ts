import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolvePermissionsForRoles, type Role } from "../../src/modules/core-saas/permissions/catalog";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service";
import { composeEffectiveScreenPermissions } from "../../src/modules/navigation/screen-access.registry";
import { buildSidebarNav, canAccessExitQueue, canAccessGovernedMenuPath, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";
import { resolveFrontendRoles } from "../src/modules/auth/auth.adapter";

const FINANCE_ROLES = ["finance", "legacy_finance"] as const;
const CLOSED = [
  "/patios/leiloes", "/patios/painel", "/patios/conferencia-vistorias", "/patios/notificacoes",
  "/patios/outros-destinos", "/patios/ordens-judiciais",
];
const governedPaths = getGovernedNavigationPaths();

function shell(roles: readonly Role[], drop?: string) {
  const permissions = resolvePermissionsForRoles(roles).filter((key) => key !== drop);
  const items = getMenuForCurrentUser({ tenantId: "10000000-0000-4000-8000-000000000001", roles, permissions, enabledModules: ["patios"], scope: "tenant" });
  const effective: readonly string[] = composeEffectiveScreenPermissions(permissions, ["patios"], []);
  const hidden = computeHiddenNavPaths(items, governedPaths, effective, roles);
  const sidebar = buildSidebarNav(resolveFrontendRoles([...roles]), hidden).flatMap((group) => group.items).map((item) => item.path);
  return { menu: { items, governedPaths }, effective, sidebar };
}

test("T-47-1: a barra lateral do Financeiro leva aos processos, e some sem a chave", () => {
  for (const role of FINANCE_ROLES) {
    const { effective, sidebar } = shell([role]);
    assert.equal(canAccessExitQueue(effective, [role], ["impound:read"], ["screen:patios.processes", "screen:patios.processDetail"]), true, role);
    assert.deepEqual(resolveFrontendRoles([role]), ["Financeiro"]);
    assert.ok(sidebar.includes("/patios/processos"), role);
    assert.equal(shell([role], "impound:read").sidebar.includes("/patios/processos"), false, role);
  }
  const source = readFileSync(new URL("../src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  assert.match(source.slice(source.indexOf("  finance: ["), source.indexOf("  inventory: [")), /\bPROCESSOS_CUSTODIA\b/);
});

test("Financeiro fica só com a ficha: menu, busca e guarda das outras telas do pátio fecham", () => {
  for (const role of FINANCE_ROLES) {
    const { menu, sidebar } = shell([role]);
    for (const path of CLOSED) {
      assert.equal(canAccessGovernedMenuPath(menu, path), false, `${role}: ${path}`);
      assert.equal(sidebar.includes(path), false, `${role}: ${path} na barra`);
    }
    for (const path of ["/patios/processos", "/patios/liberacoes"]) assert.equal(canAccessGovernedMenuPath(menu, path), true, `${role}: ${path}`);
  }
});

test("perfil somado que já lê Leilões continua com Leilões", () => {
  for (const roles of [["finance", "manager"], ["legacy_finance", "legacy_yard_operator"]] as const) {
    const { menu } = shell(roles);
    for (const path of ["/patios/leiloes", "/patios/conferencia-vistorias", "/patios/notificacoes"]) {
      assert.equal(canAccessGovernedMenuPath(menu, path), true, `${roles.join("+")}: ${path}`);
    }
  }
});

test("as rotas das telas fechadas passam pela guarda do menu do servidor", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  for (const path of CLOSED.slice(0, 4)) assert.ok(app.includes(`<GovernedMenuRouteGuard path="${path}">`), path);
});
