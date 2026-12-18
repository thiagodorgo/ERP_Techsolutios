import type { FinancialReportFilters, FinancialReportRow, ReportExportFile, ReportExportFormat } from "./report.types.js";

const HEADERS = ["Descrição", "Documento", "Categoria", "Situação", "Emissão", "Vencimento", "Pagamento", "Valor", "Valor pago", "Moeda"] as const;

export function buildReportExport(format: ReportExportFormat, filters: FinancialReportFilters, rows: readonly FinancialReportRow[]): ReportExportFile {
  const values = rows.map((row) => [
    row.partyName, row.document ?? "", row.category ?? "", statusLabel(row.status), isoDate(row.issueDate), isoDate(row.dueDate), row.paymentDate ? isoDate(row.paymentDate) : "", row.amount, row.paidAmount, row.currency,
  ]);
  const totals = ["TOTAL", "", "", "", "", "", "", moneyTotal(rows, "amount"), moneyTotal(rows, "paidAmount"), rows[0]?.currency ?? "BRL"];
  const suffix = `${filters.view}-${isoDate(new Date())}`;
  if (format === "csv") {
    const csv = [HEADERS, ...values, totals].map((line) => line.map(csvCell).join(";")).join("\r\n");
    return { body: Buffer.from(`\ufeff${csv}`, "utf8"), contentType: "text/csv; charset=utf-8", fileName: `${suffix}.csv`, rowCount: rows.length };
  }
  return { body: buildXlsx(HEADERS, [...values, totals]), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fileName: `${suffix}.xlsx`, rowCount: rows.length };
}

function moneyTotal(rows: readonly FinancialReportRow[], field: "amount" | "paidAmount"): string { return rows.reduce((sum, row) => sum + Number(row[field]), 0).toFixed(2); }

export function csvCell(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
function isoDate(value: Date): string { return value.toISOString().slice(0, 10); }
function statusLabel(status: string): string {
  return ({ open: "Em aberto", scheduled: "Agendado", partially_paid: "Parcialmente pago", paid: "Pago", in_dispute: "Em contestação", cancelled: "Cancelado" } as Record<string, string>)[status] ?? status;
}

export function buildXlsx(headers: readonly string[], rows: readonly (readonly string[])[]): Buffer {
  const sheetRows = [headers, ...rows].map((row, index) => `<row r="${index + 1}">${row.map((cell, column) => `<c r="${columnName(column)}${index + 1}" t="inlineStr"><is><t>${escapeReportMarkup(cell)}</t></is></c>`).join("")}</row>`).join("");
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Relatório" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  return zipStored(files);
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
