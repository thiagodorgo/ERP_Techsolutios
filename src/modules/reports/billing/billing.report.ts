import { sumCanonicalMoney, type BillingMoneyRow } from "./billing.money.js";

export const BILLING_HISTORY_NOTICE = "O período do sistema antigo não está incluído neste relatório.";

export function buildBillingReport(rows: readonly BillingMoneyRow[], pagination?: { limit: number; offset: number }) {
  if (pagination && (!Number.isSafeInteger(pagination.limit) || pagination.limit < 1 || !Number.isSafeInteger(pagination.offset) || pagination.offset < 0)) throw new Error("INVALID_BILLING_QUERY");
  const page = pagination ? rows.slice(pagination.offset, pagination.offset + pagination.limit) : rows;
  return { notice: BILLING_HISTORY_NOTICE, items: page.map(({ amount, currency, processId }) => ({ amount, currency, processId })), total: rows.length, totals: sumCanonicalMoney(rows) };
}
