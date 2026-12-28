import assert from "node:assert/strict";
import test from "node:test";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { canReadBillingReport } from "../src/modules/reports/billing/billing.access.js";
import { computeHiddenNavPaths } from "../frontend/src/layouts/appSidebarNav.js";
import { buildCommandDestinations } from "../frontend/src/components/command-palette/logic.js";

const billing = "/relatorios/faturamento";
const stock = "/relatorios/estoque";
const all = ["reports:read", "reports:money:read", "screen:reports.billing", "screen:reports.stock"];

test("matriz de papéis e concessões nas três superfícies", () => {
  for (const roles of [["tenant_admin"], ["manager"], ["finance"], ["auditor"], ["operator"], ["support"], [], ["operator", "finance"]]) {
    for (const missing of [null, ...all]) {
      const permissions = all.filter((p) => p !== missing);
      const menu = getMenuForCurrentUser({ userId: "u", tenantId: "t", roles, permissions, enabledModules: ["finance"] });
      const hidden = computeHiddenNavPaths([{ path: billing }, { path: stock }], [billing, stock], permissions, roles);
      const search = buildCommandDestinations(["Administrador"], (p) => permissions.includes(p), roles);
      const expectedBilling = canReadBillingReport(roles) && [all[0], all[1], all[2]].every((p) => permissions.includes(p));
      const expectedStock = [all[0], all[1], all[3]].every((p) => permissions.includes(p));
      for (const [path, expected] of [[billing, expectedBilling], [stock, expectedStock]] as const) {
        const context = `${roles.join(",")} missing=${missing} ${path}`;
        assert.equal(menu.some((item) => item.path === path), expected, `menu ${context}`);
        assert.equal(!hidden.has(path), expected, `sidebar ${context}`);
        assert.equal(search.some((item) => item.path === path), expected, `busca ${context}`);
      }
    }
  }
});
