import assert from "node:assert/strict";
import test from "node:test";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service.js";
import { billingCases, stockCases } from "../../tests/helpers/d1n-menu-cases.js";
import { buildCommandDestinations } from "../src/components/command-palette/logic.js";
import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav.js";
import { startPageGroups } from "../src/modules/account/start-page.js";
import { resolveFrontendRoles } from "../src/modules/auth/auth.adapter.js";
import {
  BILLING_REPORT_NAVIGATION,
  isBillingReportVisible,
  type BillingReportSession,
} from "../src/modules/billing-report/billing-report.access.js";

test("G-04: página, barra, busca e atalho de Faturamento respeitam papéis, concessões, módulo e menu do servidor", () => {
  const path = "/relatorios/faturamento";
  const governedPaths = getGovernedNavigationPaths();
  const actor = { userId: "u", tenantId: "t" };
  const billingEntry = getMenuForCurrentUser({
    ...actor,
    roles: ["manager"],
    permissions: ["reports:read", "reports:money:read", "screen:reports.billing"],
    enabledModules: ["finance"],
  }).find((item) => item.path === path);
  assert.ok(billingEntry, "o servidor oferece o item à sessão de referência");

  function checkSurfaces(billingSession: BillingReportSession, expected: boolean, context: string) {
    const { backendRoles, permissions, menu } = billingSession;
    const roles = resolveFrontendRoles(backendRoles ?? []);
    const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, permissions, backendRoles);
    const sidebar = buildSidebarNav(roles, hidden, null, [], billingSession);
    const search = buildCommandDestinations(roles, (permission) => permissions.includes(permission), billingSession);
    const shortcuts = startPageGroups({ roles, backendRoles, permissions }, menu);
    assert.equal(isBillingReportVisible(billingSession, BILLING_REPORT_NAVIGATION), expected, `página ${context}`);
    assert.equal(sidebar.flatMap((group) => group.items).filter((item) => item.path === path).length, Number(expected), `barra ${context}`);
    assert.equal(search.some((item) => item.path === path), expected, `busca ${context}`);
    assert.equal(shortcuts.some((group) => group.items.some((item) => item.path === path)), expected, `atalho ${context}`);
  }

  for (const { roles, permissions, enabledModules, expected, context } of billingCases()) {
    const items = getMenuForCurrentUser({ ...actor, roles, permissions, enabledModules });
    const serverVisible = items.some((item) => item.path === path);
    assert.equal(serverVisible, expected, `servidor ${context}`);
    const session = { backendRoles: roles, permissions, menu: { items, governedPaths, enabledModules } };
    checkSurfaces(session, serverVisible, `menu real ${context}`);

    // Força as duas respostas possíveis independentemente de papel, chaves e módulo.
    const otherItems = items.filter((item) => item.path !== path);
    for (const present of [false, true]) {
      checkSurfaces(
        { ...session, menu: { ...session.menu, items: present ? [...otherItems, billingEntry] : otherItems } },
        serverVisible && present,
        `menu presente=${present} ${context}`,
      );
    }
  }
});

test("Estoque em custódia continua a exigir as chaves próprias", () => {
  for (const { roles, permissions, path, expected, context } of stockCases()) {
    const hidden = computeHiddenNavPaths([{ path }], [path], permissions, roles);
    const search = buildCommandDestinations(["Administrador"], (p) => permissions.includes(p));
    assert.equal(!hidden.has(path), expected, `sidebar estoque ${context}`);
    assert.equal(search.some((item) => item.path === path), expected, `busca estoque ${context}`);
  }
});
