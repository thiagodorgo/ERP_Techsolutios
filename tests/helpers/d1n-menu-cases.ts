import { canReadBillingReport } from "../../src/modules/reports/billing/billing.access.js";

const billing = "/relatorios/faturamento";
const stock = "/relatorios/estoque";
const all = ["reports:read", "reports:money:read", "screen:reports.billing", "screen:reports.stock"];

export function* cases() {
  for (const roles of [["tenant_admin"], ["manager"], ["finance"], ["auditor"], ["operator"], ["support"], [], ["operator", "finance"]]) {
    for (const missing of [null, ...all]) {
      const permissions = all.filter((p) => p !== missing);
      const expectedBilling = canReadBillingReport(roles) && [all[0], all[1], all[2]].every((p) => permissions.includes(p));
      const expectedStock = [all[0], all[1], all[3]].every((p) => permissions.includes(p));
      for (const [path, expected] of [[billing, expectedBilling], [stock, expectedStock]] as const) {
        const context = `${roles.join(",")} missing=${missing} ${path}`;
        yield { roles, permissions, path, expected, context };
      }
    }
  }
}
