import { DEFAULT_ROLES } from "../../src/modules/core-saas/permissions/catalog.js";

const stock = "/relatorios/estoque";
const all = ["reports:read", "reports:money:read", "screen:reports.billing", "screen:reports.stock"];

const roleNames = ["tenant_admin", "manager", "finance", "auditor", "operator", "support", "inventory", "field_technician", "field_dispatcher", "viewer", "platform_admin", "super_admin", "technician"];
function singleAndPairedRoles(names: readonly string[]): string[][] {
  const pairs = names.flatMap((role, index) => names.slice(index + 1).map((other) => [role, other]));
  return [[], ...names.map((role) => [role]), ...pairs];
}

const billingPermissions = ["reports:read", "reports:money:read", "screen:reports.billing"];
const billingRoles = ["tenant_admin", "manager", "finance", "auditor"];

export function* billingCases() {
  for (const roles of singleAndPairedRoles(DEFAULT_ROLES)) {
    for (let mask = 0; mask < 2 ** billingPermissions.length; mask++) {
      const permissions = billingPermissions.filter((_, index) => (mask & (1 << index)) !== 0);
      for (const financeEnabled of [false, true]) {
        const enabledModules = financeEnabled ? ["patios", "finance"] : ["patios"];
        const expected = financeEnabled
          && roles.some((role) => billingRoles.includes(role))
          && permissions.length === billingPermissions.length;
        const context = `papéis=${roles.join(",")} chaves=${permissions.join(",")} finance=${financeEnabled}`;
        yield { roles, permissions, enabledModules, expected, context };
      }
    }
  }
}

export function* stockCases() {
  for (const roles of singleAndPairedRoles(roleNames)) {
    for (const missing of [null, ...all]) {
      const permissions = all.filter((p) => p !== missing);
      const expected = ["reports:read", "reports:money:read", "screen:reports.stock"].every((p) => permissions.includes(p));
      const context = `${roles.join(",")} missing=${missing} ${stock}`;
      yield { roles, permissions, path: stock, expected, context };
    }
  }
}
