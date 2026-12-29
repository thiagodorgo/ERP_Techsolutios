export function m04ArchivePayloadVersion(table: string): `m04_fin_${string}@1` {
  return `m04_fin_${table}@1`;
}

/**
 * Read contract of projectM04Batch(financialMoney: true). Money comes from
 * the posted ledger and never from the evidence payload. An archive-only
 * batch or a terminal archive map is insufficient to post money.
 */
export const M04_FINANCIAL_REPORT_CONTRACT = {
  version: "m04-financial-report@1",
  doneState: "done",
  archivedEvidenceModel: "HistoricalRecord",
  titleModel: "FinancialTitle",
  entryModel: "FinancialEntry",
  adjustmentModel: "FinancialTitleChange",
  archivePrefix: "m04fin__",
  actionPrefix: "m04:",
  evidenceVersions: {
    contas: m04ArchivePayloadVersion("contas"),
    conta_corrente: m04ArchivePayloadVersion("conta_corrente"),
  },
  views: {
    payable_open: { direction: "payable", paid: false, date: "dueDate", cents: "amountCents" },
    payable_paid: { direction: "payable", paid: true, date: "paymentDate", cents: "paidCents" },
    receivable_open: { direction: "receivable", paid: false, date: "dueDate", cents: "amountCents" },
    receivable_paid: { direction: "receivable", paid: true, date: "paymentDate", cents: "paidCents" },
  },
  scope: {
    organization: "FinancialTitle.tenant_id",
    branch: "FinancialTitle.yard.branch_id",
    yard: "FinancialTitle.yard_id",
    operational: "FinancialTitle.work_order_id",
  },
} as const;

export function m04ReportDecimalToCents(decimal: string): bigint {
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(decimal);
  if (!parts) throw new Error("legacy_m04_invalid_report_amount");
  return BigInt(parts[1]!) * 100n + BigInt((parts[2] ?? "").padEnd(2, "0"));
}
