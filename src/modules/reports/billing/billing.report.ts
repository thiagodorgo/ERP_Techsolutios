import { buildXlsx } from "../report.export.js";
import { sumCanonicalMoney, type BillingMoneyRow } from "./billing.money.js";

export const BILLING_HISTORY_NOTICE = "O período do sistema antigo não está incluído neste relatório.";

export function buildBillingReport(rows: readonly BillingMoneyRow[], pagination?: { limit: number; offset: number }) {
  if (pagination && (!Number.isSafeInteger(pagination.limit) || pagination.limit < 1 || !Number.isSafeInteger(pagination.offset) || pagination.offset < 0)) throw new Error("INVALID_BILLING_QUERY");
  const page = pagination ? rows.slice(pagination.offset, pagination.offset + pagination.limit) : rows;
  const totals = sumCanonicalMoney(rows);
  return { ...(pagination ? { limit: pagination.limit, offset: pagination.offset } : {}), notice: BILLING_HISTORY_NOTICE, currency: totals.currency, items: page.map(({ amount, currency, processId }) => ({ amount, currency, processId })), total: rows.length, totals };
}

export function exportBillingCsv(report: ReturnType<typeof buildBillingReport>): string {
  if (report.items.length !== report.total) throw new Error("INCOMPLETE_BILLING_EXPORT");
  const cell = (value: string) => `"${(/^[=+@\-\t\r]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
  const lines = [cell(report.notice), "Processo,Moeda,Valor", ...report.items.map((item) => [item.processId, item.currency, item.amount].map(cell).join(",")), ["Total", report.totals.currency ?? "", report.totals.total].map(cell).join(",")];
  return lines.join("\r\n") + "\r\n";
}

export function exportBillingXlsx(report: ReturnType<typeof buildBillingReport>) {
  if (report.items.length !== report.total) throw new Error("INCOMPLETE_BILLING_EXPORT");
  const rows = [
    [report.notice, "", ""],
    ...report.items.map((item) => [item.processId, item.currency, item.amount]),
    ["Total", report.totals.currency ?? "", report.totals.total],
  ];
  return { body: buildXlsx(["Processo", "Moeda", "Valor"], rows), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName: "faturamento.xlsx", rowCount: report.items.length };
}
