import type { ReportExportFile, ReportExportFormat } from "../report.types.js";
import { exportBillingCsv, exportBillingXlsx, type buildBillingReport } from "./billing.report.js";

export function buildBillingExport(format: ReportExportFormat, report: ReturnType<typeof buildBillingReport>): ReportExportFile {
  if (format === "xlsx") return exportBillingXlsx(report);
  return {
    body: Buffer.from(`\ufeff${exportBillingCsv(report)}`, "utf8"),
    contentType: "text/csv; charset=utf-8",
    fileName: "faturamento.csv",
    rowCount: report.items.length,
  };
}
