import { sumCanonicalMoney, type BillingMoneyRow } from "./billing.money.js";

export const BILLING_HISTORY_NOTICE = "O período do sistema antigo não está incluído neste relatório.";

export function buildBillingReport(rows: readonly BillingMoneyRow[]) {
  return { notice: BILLING_HISTORY_NOTICE, totals: sumCanonicalMoney(rows) };
}
