import assert from "node:assert/strict";
import test from "node:test";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../../src/modules/navigation/navigation.service.js";
import { billingCases } from "../../tests/helpers/d1n-menu-cases.js";
import { buildCommandDestinations } from "../src/components/command-palette/logic.js";
import { buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav.js";
import { startPageGroups } from "../src/modules/account/start-page.js";
import { resolveFrontendRoles } from "../src/modules/auth/auth.adapter.js";
import {
  BILLING_REPORT_NAVIGATION, NOTICE_EDICT_NAVIGATION,
  REPORT_NAVIGATION_ITEMS,
  STOCK_CUSTODY_NAVIGATION,
  isReportNavigationVisible,
  type ReportNavigationSession,
} from "../src/modules/navigation/report-navigation.access.js";

test("G-04 e G-07: matriz de Faturamento e Estoque em custódia no servidor, página, barra, busca e atalho", () => {
  const governedPaths = getGovernedNavigationPaths();
  const actor = { userId: "u", tenantId: "t" };
  const referenceItems = getMenuForCurrentUser({
    ...actor,
    roles: ["manager"],
    permissions: [...new Set(REPORT_NAVIGATION_ITEMS.flatMap((item) => [...item.permissions]))],
    enabledModules: ["finance", "patios"],
  });
  // B-LEG-M05-07: o edital usa os mesmos casos, com a permissão, a chave de tela e o módulo dele.
  const edictKeys: Readonly<Record<string, string>> = { "reports:money:read": "impound:notice_edict", "screen:reports.billing": "screen:reports.noticeEdict" };

  for (const report of REPORT_NAVIGATION_ITEMS) {
    const { path } = report;
    const referenceItem = referenceItems.find((item) => item.path === path);
    assert.ok(referenceItem, `o servidor oferece ${path} à sessão de referência`);

    function checkSurfaces(reportSession: ReportNavigationSession, expected: boolean, context: string) {
      const { backendRoles, permissions, menu } = reportSession;
      const roles = resolveFrontendRoles(backendRoles ?? []);
      const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, permissions, backendRoles);
      const sidebar = buildSidebarNav(roles, hidden, null, [], reportSession);
      const search = buildCommandDestinations(roles, (permission) => permissions.includes(permission), reportSession);
      const shortcuts = startPageGroups({ roles, backendRoles, permissions }, menu);
      assert.equal(search.some((item) => item.path === path), expected, `busca ${context}`);
      assert.equal(sidebar.flatMap((group) => group.items).filter((item) => item.path === path).length, Number(expected), `barra ${context}`);
      assert.equal(shortcuts.some((group) => group.items.some((item) => item.path === path)), expected, `atalho ${context}`);
      assert.equal(isReportNavigationVisible(reportSession, report), expected, `página ${context}`);
    }

    for (const row of billingCases()) {
      const { roles } = row;
      const isBilling = path === BILLING_REPORT_NAVIGATION.path;
      const isEdict = path === NOTICE_EDICT_NAVIGATION.path;
      const enabledModules = isEdict ? row.enabledModules.map((key) => key === "finance" ? "patios" : key) : row.enabledModules;
      const permissions = isBilling ? row.permissions
        : isEdict ? row.permissions.map((key) => edictKeys[key] ?? key)
        : row.permissions.map((key) => key === "screen:reports.billing" ? "screen:reports.stock" : key);
      const expected = isBilling ? row.expected
        : isEdict ? enabledModules.includes("patios") && NOTICE_EDICT_NAVIGATION.permissions.every((key) => permissions.includes(key))
        : enabledModules.includes("finance") && STOCK_CUSTODY_NAVIGATION.permissions.every((key) => permissions.includes(key));
      const context = `${path} papéis=${roles.join(",")} chaves=${permissions.join(",")} módulos=${enabledModules.join(",")}`;
      const items = getMenuForCurrentUser({ ...actor, roles, permissions, enabledModules });
      const serverVisible = items.some((item) => item.path === path);
      assert.equal(serverVisible, expected, `servidor ${context}`);
      const session = { backendRoles: roles, permissions, menu: { items, governedPaths, enabledModules } };
      checkSurfaces(session, serverVisible, `menu real ${context}`);

      const otherItems = items.filter((item) => item.path !== path);
      for (const present of [false, true]) {
        checkSurfaces(
          { ...session, menu: { ...session.menu, items: present ? [...otherItems, referenceItem] : otherItems } },
          serverVisible && present,
          `menu presente=${present} ${context}`,
        );
      }
    }
  }
});
