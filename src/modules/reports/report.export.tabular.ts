import { buildXlsx, csvCell } from "./report.export.js";
import type { ReportExportFile, ReportExportFormat } from "./report.types.js";

// B-LEG-M13-02 — CSV/XLSX generico dos relatorios de movimentacao e de remocoes. Reusa os primitivos
// do M13-01 (csvCell/buildXlsx) e acrescenta so a montagem do envelope ReportExportFile.
export function buildTabularExport(
  format: ReportExportFormat,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  totalsRow: readonly string[] | null,
  fileNamePrefix: string,
  summaryRows: readonly (readonly string[])[] = [],
): ReportExportFile {
  const sheetRows = totalsRow ? [...rows, ...summaryRows, totalsRow] : [...rows, ...summaryRows];
  if (format === "csv") {
    const csv = [columns, ...sheetRows].map((line) => line.map(csvCell).join(";")).join("\r\n");
    return {
      body: Buffer.from(`\ufeff${csv}`, "utf8"),
      contentType: "text/csv; charset=utf-8",
      fileName: `${fileNamePrefix}-${new Date().toISOString().slice(0, 10)}.csv`,
      rowCount: rows.length,
    };
  }
  return {
    body: buildXlsx(columns, sheetRows),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: `${fileNamePrefix}-${new Date().toISOString().slice(0, 10)}.xlsx`,
    rowCount: rows.length,
  };
}
