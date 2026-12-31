import type { FinancialReportColumnKey, FinancialReportCurrencyTotals, FinancialReportRow, FinancialReportSpec, ReportExportFile, ReportExportFormat } from "./report.types.js";

const queriedFinancialSpecs = new WeakSet<object>();
export function registerQueriedFinancialSpec(spec: FinancialReportSpec): void { queriedFinancialSpecs.add(spec); }

export function buildReportExport(format: ReportExportFormat, spec: FinancialReportSpec, rows: readonly FinancialReportRow[], pendingReviewCount = 0): ReportExportFile {
  if (!queriedFinancialSpecs.has(spec)) throw new Error("financial_report_spec_not_queried");
  const headers = spec.profile.columns.map((column) => column.label);
  const byCurrency = financialTotalsByCurrency(rows);
  const mixed = byCurrency.length > 1;
  const totalField = spec.profile.totalField;
  const values = rows.map((row) => spec.profile.columns.map(({ key }) => {
    const cell = financialCell(row, key);
    return mixed && (key === "amount" || key === "paidAmount") ? cell + " " + row.currency : cell;
  }));
  const totals = (byCurrency.length ? byCurrency : [{ currency: "", totalAmount: "0.00", totalPaidAmount: "0.00" }])
    .map(({ currency, totalAmount, totalPaidAmount }) => spec.profile.columns.map(({ key }, index) => {
      if (index === 0) return mixed ? "TOTAL " + currency : "TOTAL";
      return key === totalField ? (totalField === "amount" ? totalAmount : totalPaidAmount) : "";
    }));
  const notice = pendingReviewCount > 0
    ? [headers.map((_, index) => index === 0 ? `Pendentes de conferência: ${pendingReviewCount}` : "")]
    : [];
  const body = [...values, ...notice, ...totals];
  const suffix = `${spec.view}-${isoDate(spec.generatedAt)}`;
  if (format === "csv") {
    const csv = [headers, ...body].map((line) => line.map(csvCell).join(";")).join("\r\n");
    return { body: Buffer.from(`\ufeff${csv}`, "utf8"), contentType: "text/csv; charset=utf-8", fileName: `${suffix}.csv`, rowCount: rows.length };
  }
  return { body: buildXlsx(headers, body), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName: `${suffix}.xlsx`, rowCount: rows.length };
}

export function moneyFromDecimalStrings(values: readonly string[]): string {
  const cents = values.reduce((total, value) => {
    const match = /^(-?)(\d+)\.(\d{2})$/.exec(value);
    if (!match) throw new Error("invalid_money");
    const amount = BigInt(match[2]!) * 100n + BigInt(match[3]!);
    return total + (match[1] === "-" ? -amount : amount);
  }, 0n);
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function financialTotalsByCurrency(rows: readonly FinancialReportRow[]): readonly FinancialReportCurrencyTotals[] {
  const grouped = new Map<string, { amounts: string[]; paidAmounts: string[] }>();
  for (const { currency, amount, paidAmount } of rows) {
    const group = grouped.get(currency) ?? { amounts: [], paidAmounts: [] };
    group.amounts.push(amount);
    group.paidAmounts.push(paidAmount);
    grouped.set(currency, group);
  }
  return [...grouped.keys()].sort().map((currency) => {
    const { amounts, paidAmounts } = grouped.get(currency)!;
    return {
      currency,
      totalAmount: moneyFromDecimalStrings(amounts),
      totalPaidAmount: moneyFromDecimalStrings(paidAmounts),
    };
  });
}

function financialCell(row: FinancialReportRow, key: FinancialReportColumnKey): string {
  if (key === "dueDate") return isoDate(row.dueDate);
  if (key === "paymentDate") return row.paymentDate ? isoDate(row.paymentDate) : "";
  return row[key] ?? "";
}

export function csvCell(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
function isoDate(value: Date): string { return value.toISOString().slice(0, 10); }

export type XlsxCell = string | { readonly decimal: string };

interface XlsxLayout {
  readonly merges: readonly string[];
  readonly highlightedCells?: ReadonlySet<string>;
}

export function buildXlsx(headers: readonly string[], rows: readonly (readonly string[])[]): Buffer;
export function buildXlsx(headers: readonly string[], rows: readonly (readonly XlsxCell[])[], layout: XlsxLayout): Buffer;
export function buildXlsx(headers: readonly string[], rows: readonly (readonly XlsxCell[])[], layout?: XlsxLayout): Buffer {
  const sheetRows = [headers, ...rows].map((row, index) => {
    const line = index + 1;
    const cells = row.map((cell, column) => {
      const text = xlsxCellText(cell);
      const space = layout && /^\s|\s$/.test(text) ? ' xml:space="preserve"' : "";
      const value = layout ? text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "") : text;
      const address = columnName(column) + line;
      const style = layout?.highlightedCells?.has(address) ? ' s="1"' : "";
      return `<c r="${address}"${style} t="inlineStr"><is><t${space}>${escapeReportMarkup(value)}</t></is></c>`;
    }).join("");
    return `<row r="${line}">${cells}</row>`;
  }).join("");
  const merges = layout?.merges ?? [];
  const mergeCells = merges.map((ref) => {
    if (!/^[A-Z]+[1-9]\d*:[A-Z]+[1-9]\d*$/.test(ref)) throw new Error("invalid_xlsx_merge");
    return `<mergeCell ref="${ref}"/>`;
  }).join("");
  const sheetMerges = mergeCells ? `<mergeCells count="${merges.length}">${mergeCells}</mergeCells>` : "";
  const hasHighlights = (layout?.highlightedCells?.size ?? 0) > 0;
  const stylePart = hasHighlights
    ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    : "";
  const styleRelationship = hasHighlights
    ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    : "";
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${stylePart}</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Relatório" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>${styleRelationship}</Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData>${sheetMerges}</worksheet>`,
  };
  if (hasHighlights) files["xl/styles.xml"] = highlightedCellStyles;
  return zipStored(files);
}

const highlightedCellStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFE599"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function xlsxCellText(cell: XlsxCell): string {
  if (typeof cell === "string") return safeTextCell(cell);
  if (!/^-?\d+(?:[,.]\d+)?$/.test(cell.decimal)) throw new Error("invalid_xlsx_decimal");
  return cell.decimal;
}

export function zipStored(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const fileName = Buffer.from(name); const data = Buffer.from(text); const crc = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(fileName.length, 26);
    locals.push(local, fileName, data);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fileName.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, fileName); offset += local.length + fileName.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

function crc32(buffer: Buffer): number { let crc = 0xffffffff; for (const byte of buffer) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
function columnName(index: number): string { let value = index + 1; let result = ""; while (value) { value--; result = String.fromCharCode(65 + (value % 26)) + result; value = Math.floor(value / 26); } return result; }
export function escapeReportMarkup(value: string): string { return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function safeTextCell(value: string): string { return /^[=+\-@]/.test(value) ? `'${value}` : value; }
