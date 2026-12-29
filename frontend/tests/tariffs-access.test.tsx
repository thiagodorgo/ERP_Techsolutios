import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

import { resolvePermissionsForRoles } from "../../src/modules/core-saas/permissions/catalog";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service";
import { composeEffectiveScreenPermissions } from "../../src/modules/navigation/screen-access.registry";
import { GovernedMenuRouteGuard } from "../src/guards/GovernedMenuRouteGuard";
import { TariffsRouteGuard } from "../src/guards/TariffsRouteGuard";
import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";
import type { ReportNavigationOutletContext } from "../src/modules/navigation/report-navigation.access";

const path = "/cadastros/tarifas";

test("menu e rota web de Tarifas seguem o acesso efetivo da Consulta gerencial", () => {
  const roles = ["legacy_management_consultation"] as const;
  const base = resolvePermissionsForRoles(roles);
  const enabledModules = ["master_data"];
  for (const allowed of [false, true]) {
    const adjusted = allowed ? [...base, "screen:billing_catalog"] : base;
    const items = getMenuForCurrentUser({
      userId: "consulta", tenantId: "empresa", roles: [...roles], enabledModules,
      permissions: composeEffectiveScreenPermissions(adjusted, enabledModules, []),
    });
    assert.equal(items.some((item) => item.path === path), allowed);
    const menu = { items, governedPaths: getGovernedNavigationPaths(), enabledModules };
    // A sessão inicial conserva somente a ação. O ajuste individual vem no menu do servidor.
    const context: ReportNavigationOutletContext = {
      reportSession: { backendRoles: ["legacy_management_consultation"], permissions: ["tariffs:read"], menu },
      navigationLoading: false,
    };
    const nav = buildSidebarNav([], computeHiddenNavPaths(menu.items, menu.governedPaths));
    assert.equal(nav.some((group) => group.items.some((item) => item.path === path)), allowed);
    const html = renderToString(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route path={path} element={<TariffsRouteGuard>Cadastro de tarifas</TariffsRouteGuard>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    assert.equal(html.includes("Cadastro de tarifas"), allowed);
    assert.equal(html.includes("Acesso não autorizado"), !allowed);
  }
});


test("G3: rota de Serviços segue o menu efetivo, incluindo negação individual e módulo ausente", () => {
  const path = "/cadastros/servicos";
  const scenarios = [
    { role: "viewer", modules: ["master_data"], denied: [], open: false },
    { role: "finance", modules: ["master_data"], denied: [], open: true },
    { role: "finance", modules: ["master_data"], denied: ["screen:registry.serviceCatalog"], open: false },
    { role: "finance", modules: [], denied: [], open: false },
  ] as const;
  for (const { role, modules, denied, open } of scenarios) {
    const permissions = resolvePermissionsForRoles([role]).filter((key) => !denied.some((entry) => entry === key));
    const items = getMenuForCurrentUser({
      userId: "usuario", tenantId: "empresa", roles: [role], enabledModules: modules,
      permissions: composeEffectiveScreenPermissions(permissions, modules, denied),
    });
    const menu = { items, governedPaths: getGovernedNavigationPaths(), enabledModules: modules };
    const context: ReportNavigationOutletContext = {
      reportSession: { backendRoles: [role], permissions, menu },
      navigationLoading: false,
    };
    const sidebar = buildSidebarNav(role === "finance" ? ["Financeiro"] : [], computeHiddenNavPaths(menu.items, menu.governedPaths));
    assert.equal(sidebar.some((group) => group.items.some((item) => item.path === path)), open);
    const html = renderToString(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route path={path} element={<GovernedMenuRouteGuard path={path}>Catálogo de serviços</GovernedMenuRouteGuard>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    assert.equal(html.includes("Catálogo de serviços"), open);
    assert.equal(html.includes("Acesso não autorizado"), !open);
  }
});
