import { inflateRawSync } from "node:zlib";

import {
  RESULT_COLUMNS,
  resultColumnForTitle,
  type AuctionResultColumnKey,
} from "./auction-result-columns.js";

export interface XlsxLimits {
  readonly maxFileBytes: number;
  readonly maxRows: number;
  readonly maxInflatedBytes: number;
}

export type XlsxCellType = "text" | "number" | "date" | "boolean" | "error";

export interface XlsxCell {
  readonly column: string;
  readonly columnIndex: number;
  readonly line: number;
  readonly type: XlsxCellType;
  readonly raw: string;
  readonly text: string;
}

export interface XlsxRow {
  readonly line: number;
  readonly cells: readonly XlsxCell[];
}

export interface XlsxRows {
  readonly sheetName: string;
  readonly date1904: boolean;
  readonly rows: readonly XlsxRow[];
}

export interface AuctionResultSheetRow {
  readonly sourceLine: number;
  readonly lot: string;
  readonly plate: string;
  readonly chassis: string;
  readonly renavam: string;
  readonly vehicle: string;
  readonly result: "SOLD" | "NO_BID" | "UNPAID";
  readonly saleAmountCents: bigint | null;
  readonly auctionDate: string | null;
  readonly bidderName: string;
  readonly bidderDocument: string;
  readonly invoiceNumber: string;
  readonly noticeNumber: string;
  readonly noticeDate: string | null;
  readonly observation: string;
  readonly warnings: readonly string[];
}

export class XlsxResultError extends Error {
  constructor(
    public readonly code: string,
    public readonly line?: number,
    public readonly column?: string,
    message?: string,
  ) {
    super(message ?? locationMessage(code, line, column));
    this.name = "XlsxResultError";
  }
}

const DEFAULT_LIMITS: XlsxLimits = {
  maxFileBytes: 1024 * 1024,
  maxRows: 5000,
  maxInflatedBytes: 20 * 1024 * 1024,
};

interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

export function readXlsx(buffer: Buffer, requested: Partial<XlsxLimits> = {}): XlsxRows {
  const limits = resolvedLimits(requested);
  if (buffer.length > limits.maxFileBytes) throw new XlsxResultError("XLSX_TOO_LARGE", undefined, undefined, "Arquivo .xlsx excede 1 MB.");
  if (isOleContainer(buffer)) throw new XlsxResultError("XLSX_LEGACY_OR_ENCRYPTED", undefined, undefined, "Salve como .xlsx, sem senha.");
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new XlsxResultError("XLSX_REQUIRED", undefined, undefined, "Envie um arquivo .xlsx; .xls e .csv não são aceitos.");
  }

  const files = new Map(readZip(buffer, limits).map((entry) => [entry.name, entry.data]));
  for (const [name, data] of files) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) assertSafeXml(data, name);
  }

  const workbookXml = requiredXml(files, "xl/workbook.xml");
  const relationsXml = requiredXml(files, "xl/_rels/workbook.xml.rels");
  const date1904 = /<workbookPr\b[^>]*\bdate1904=(?:"1"|'1'|"true"|'true')/i.test(workbookXml);
  const relations = workbookRelationships(relationsXml);
  const sharedStrings = parseSharedStrings(optionalXml(files, "xl/sharedStrings.xml"));
  const dateStyles = parseDateStyles(optionalXml(files, "xl/styles.xml"));
  const sheets = workbookSheets(workbookXml).filter((sheet) => sheet.visible);
  if (sheets.length === 0) throw new XlsxResultError("XLSX_NO_VISIBLE_SHEET", undefined, undefined, "Arquivo .xlsx sem planilha visível.");

  let best: XlsxRows | undefined;
  let bestScore = -1;
  for (const sheet of sheets) {
    const target = relations.get(sheet.relationshipId);
    if (!target) continue;
    const path = relationshipTarget(target);
    const rows = parseWorksheet(requiredXml(files, path), sharedStrings, dateStyles, date1904, limits);
    const candidate = { sheetName: sheet.name, date1904, rows } satisfies XlsxRows;
    const score = headerScore(rows);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
    if (score === RESULT_COLUMNS.length) return candidate;
  }
  if (!best) throw new XlsxResultError("XLSX_NO_WORKSHEET", undefined, undefined, "Arquivo .xlsx corrompido: planilha não encontrada.");
  return best;
}

export function parseResultSheet(input: XlsxRows): AuctionResultSheetRow[] {
  const header = findHeader(input.rows);
  const rows: AuctionResultSheetRow[] = [];
  for (const row of input.rows) {
    if (row.line <= header.line) continue;
    if (row.cells.every((cell) => cell.text.trim() === "")) continue;
    const cells = new Map(row.cells.map((cell) => [cell.columnIndex, cell]));
    const getCell = (key: AuctionResultColumnKey): XlsxCell | undefined => cells.get(header.columns.get(key)!);
    const text = (key: AuctionResultColumnKey): string => getCell(key)?.text.trim() ?? "";
    const result = parseResult(text("result"), row.line, columnFor(header, "result"));
    const amountCell = getCell("saleAmount");
    let saleAmountCents: bigint | null = null;
    if (amountCell && amountCell.raw.trim() !== "") {
      const cell = amountCell.type === "number" ? { ...amountCell, raw: normalizeExcelNumericMoney(amountCell.raw) } : amountCell;
      const money = decimalTextToCents(cell.raw);
      if (money === null) throw fieldError("INVALID_MONEY", row.line, amountCell.column, "valor monetário inválido");
      saleAmountCents = money;
    }
    if (result === "SOLD" && saleAmountCents === null) throw fieldError("MONEY_REQUIRED", row.line, columnFor(header, "saleAmount"), "valor da venda obrigatório");

    const auctionDate = parseDateCell(getCell("auctionDate"), row.line, columnFor(header, "auctionDate"));
    const noticeDate = parseDateCell(getCell("noticeDate"), row.line, columnFor(header, "noticeDate"));
    const bidderName = text("bidderName");
    const bidderDocument = digits(text("bidderDocument"));
    if (result === "SOLD" && bidderName === "") throw fieldError("BIDDER_REQUIRED", row.line, columnFor(header, "bidderName"), "nome do arrematante obrigatório");
    if (result === "SOLD" && !validCpfOrCnpj(bidderDocument)) throw fieldError("DOCUMENT_INVALID", row.line, columnFor(header, "bidderDocument"), "CPF ou CNPJ inválido");
    const invoiceNumber = text("invoiceNumber");
    rows.push({
      sourceLine: row.line,
      lot: text("lot"),
      plate: text("plate").toUpperCase().replace(/[^A-Z0-9]/g, ""),
      chassis: text("chassis").toUpperCase().replace(/\s+/g, ""),
      renavam: digits(text("renavam")),
      vehicle: text("vehicle"),
      result,
      saleAmountCents,
      auctionDate,
      bidderName,
      bidderDocument,
      invoiceNumber,
      noticeNumber: text("noticeNumber"),
      noticeDate,
      observation: text("observation"),
      warnings: result === "SOLD" && invoiceNumber === "" ? ["INVOICE_NUMBER_MISSING"] : [],
    });
  }
  return rows;
}

function resolvedLimits(requested: Partial<XlsxLimits>): XlsxLimits {
  const limits = { ...DEFAULT_LIMITS, ...requested };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new XlsxResultError("XLSX_INVALID_LIMITS");
  }
  return limits;
}

function isOleContainer(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"));
}

function readZip(buffer: Buffer, limits: XlsxLimits): ZipEntry[] {
  const endOffset = findEndOfCentralDirectory(buffer);
  if (endOffset < 0) throw corrupt();
  const disk = readUInt16(buffer, endOffset + 4);
  const centralDisk = readUInt16(buffer, endOffset + 6);
  const entriesOnDisk = readUInt16(buffer, endOffset + 8);
  const entryCount = readUInt16(buffer, endOffset + 10);
  const centralSize = readUInt32(buffer, endOffset + 12);
  const centralOffset = readUInt32(buffer, endOffset + 16);
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount || entryCount === 0 || entryCount === 0xffff) throw corrupt();
  if (centralOffset + centralSize > endOffset) throw corrupt();

  const result: ZipEntry[] = [];
  const seen = new Set<string>();
  let cursor = centralOffset;
  let inflated = 0;
  for (let index = 0; index < entryCount; index++) {
    if (readUInt32(buffer, cursor) !== 0x02014b50) throw corrupt();
    const flags = readUInt16(buffer, cursor + 8);
    const method = readUInt16(buffer, cursor + 10);
    const expectedCrc = readUInt32(buffer, cursor + 16);
    const compressedSize = readUInt32(buffer, cursor + 20);
    const uncompressedSize = readUInt32(buffer, cursor + 24);
    const nameLength = readUInt16(buffer, cursor + 28);
    const extraLength = readUInt16(buffer, cursor + 30);
    const commentLength = readUInt16(buffer, cursor + 32);
    const localOffset = readUInt32(buffer, cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd + extraLength + commentLength > buffer.length) throw corrupt();
    const name = buffer.subarray(cursor + 46, nameEnd).toString("utf8").replace(/\\/g, "/");
    assertEntryName(name);
    if (seen.has(name)) throw corrupt();
    seen.add(name);
    if ((flags & 0x1) !== 0) throw new XlsxResultError("XLSX_ENCRYPTED", undefined, undefined, "Salve como .xlsx, sem senha.");
    if (method !== 0 && method !== 8) throw new XlsxResultError("XLSX_UNSUPPORTED_COMPRESSION", undefined, undefined, "Arquivo .xlsx usa compressão não suportada.");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw corrupt();
    if (readUInt32(buffer, localOffset) !== 0x04034b50) throw corrupt();
    const localNameLength = readUInt16(buffer, localOffset + 26);
    const localExtraLength = readUInt16(buffer, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset) throw corrupt();
    const compressed = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    try {
      data = method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: Math.max(DEFAULT_LIMITS.maxInflatedBytes, limits.maxInflatedBytes) + 1 });
    } catch {
      throw new XlsxResultError("XLSX_TOO_LARGE_OR_CORRUPT", undefined, undefined, "Arquivo .xlsx grande demais ou corrompido.");
    }
    inflated += data.length;
    if (inflated > limits.maxInflatedBytes) throw tooLarge();
    if (data.length !== uncompressedSize || crc32(data) !== expectedCrc) throw corrupt();
    result.push({ name, data });
    cursor = nameEnd + extraLength + commentLength;
  }
  if (cursor !== centralOffset + centralSize) throw corrupt();
  return result;
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  const first = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= first; offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      const commentLength = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === buffer.length) return offset;
    }
  }
  return -1;
}

function assertEntryName(name: string): void {
  const parts = name.split("/");
  if (name === "" || name.startsWith("/") || /^[A-Za-z]:/.test(name) || parts.includes("..")) throw corrupt();
}

function assertSafeXml(data: Buffer, name: string): void {
  const text = data.toString("utf8");
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(text)) {
    throw new XlsxResultError("XLSX_UNSAFE_XML", undefined, undefined, `Arquivo .xlsx recusado: DOCTYPE/ENTITY em ${name}.`);
  }
}

function requiredXml(files: Map<string, Buffer>, name: string): string {
  const data = files.get(name);
  if (!data) throw corrupt();
  return data.toString("utf8");
}

function optionalXml(files: Map<string, Buffer>, name: string): string | undefined {
  return files.get(name)?.toString("utf8");
}

function workbookRelationships(xml: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const tag of xml.matchAll(/<Relationship\b([^>]*)\/?\s*>/gi)) {
    const attributes = xmlAttributes(tag[1] ?? "");
    if (attributes.Id && attributes.Target) result.set(attributes.Id, attributes.Target);
  }
  return result;
}

function workbookSheets(xml: string): { name: string; relationshipId: string; visible: boolean }[] {
  const result: { name: string; relationshipId: string; visible: boolean }[] = [];
  for (const tag of xml.matchAll(/<sheet\b([^>]*)\/?\s*>/gi)) {
    const attributes = xmlAttributes(tag[1] ?? "");
    const relationshipId = attributes["r:id"];
    if (!attributes.name || !relationshipId) continue;
    result.push({ name: decodeXml(attributes.name), relationshipId, visible: !attributes.state || attributes.state === "visible" });
  }
  return result;
}

function relationshipTarget(target: string): string {
  const normalized = target.replace(/\\/g, "/").replace(/^\//, "");
  const path = normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
  assertEntryName(path);
  return path;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)].map((match) => textNodes(match[1] ?? ""));
}

function parseDateStyles(xml: string | undefined): Set<number> {
  if (!xml) return new Set();
  const custom = new Map<number, string>();
  for (const tag of xml.matchAll(/<numFmt\b([^>]*)\/?\s*>/gi)) {
    const attributes = xmlAttributes(tag[1] ?? "");
    if (attributes.numFmtId && attributes.formatCode) custom.set(Number(attributes.numFmtId), decodeXml(attributes.formatCode));
  }
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/i.exec(xml)?.[1] ?? "";
  const result = new Set<number>();
  let styleIndex = 0;
  for (const tag of cellXfs.matchAll(/<xf\b([^>]*)\/?\s*>/gi)) {
    const attributes = xmlAttributes(tag[1] ?? "");
    const id = Number(attributes.numFmtId ?? 0);
    const format = custom.get(id);
    if (BUILTIN_DATE_FORMATS.has(id) || (format && isDateFormat(format))) result.add(styleIndex);
    styleIndex++;
  }
  return result;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(format: string): boolean {
  const stripped = format.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*]/g, "");
  return /[dmy]/i.test(stripped);
}

function parseWorksheet(
  xml: string,
  sharedStrings: readonly string[],
  dateStyles: ReadonlySet<number>,
  date1904: boolean,
  limits: XlsxLimits,
): XlsxRow[] {
  const rows: XlsxRow[] = [];
  for (const match of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/gi)) {
    const rowAttributes = xmlAttributes(match[1] ?? "");
    const line = Number(rowAttributes.r ?? rows.length + 1);
    if (!Number.isSafeInteger(line) || line <= 0) throw corrupt();
    if (rows.length + 1 > limits.maxRows) throw new XlsxResultError("XLSX_TOO_MANY_ROWS", line, undefined, "Arquivo .xlsx excede o limite de linhas.");
    const cells: XlsxCell[] = [];
    for (const cellMatch of (match[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
      const attributes = xmlAttributes(cellMatch[1] ?? "");
      const reference = attributes.r;
      const position = reference ? /^([A-Z]+)(\d+)$/i.exec(reference) : null;
      if (!position) throw corrupt();
      const column = position[1]!.toUpperCase();
      const columnIndex = columnIndexFromName(column);
      const body = cellMatch[2] ?? "";
      const valueMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
      if (/<f\b/i.test(body) && !valueMatch) {
        throw fieldError("FORMULA_WITHOUT_RESULT", line, column, "fórmula sem resultado salvo");
      }
      const rawValue = valueMatch ? decodeXml(valueMatch[1] ?? "") : "";
      const type = attributes.t ?? "n";
      let raw = rawValue;
      let text = rawValue;
      let cellType: XlsxCellType = "number";
      if (type === "s") {
        const index = Number(rawValue);
        if (!Number.isSafeInteger(index) || index < 0 || sharedStrings[index] === undefined) throw corrupt();
        raw = sharedStrings[index]!; text = raw; cellType = "text";
      } else if (type === "inlineStr") {
        raw = textNodes(body); text = raw; cellType = "text";
      } else if (type === "str") {
        cellType = "text";
      } else if (type === "b") {
        cellType = "boolean"; text = rawValue === "1" ? "TRUE" : "FALSE";
      } else if (type === "e") {
        cellType = "error";
      } else {
        const style = Number(attributes.s ?? -1);
        if (dateStyles.has(style) && rawValue !== "") {
          cellType = "date";
          text = excelSerialToIso(rawValue, date1904, line, column);
        }
      }
      cells.push({ column, columnIndex, line, type: cellType, raw, text });
    }
    rows.push({ line, cells });
  }
  return rows;
}

function headerScore(rows: readonly XlsxRow[]): number {
  return rows.slice(0, 20).reduce((best, row) => {
    const keys = new Set(row.cells.map((cell) => resultColumnForTitle(cell.text)?.key).filter(Boolean));
    return Math.max(best, keys.size);
  }, 0);
}

function findHeader(rows: readonly XlsxRow[]): { line: number; columns: Map<AuctionResultColumnKey, number> } {
  let best = { line: rows[0]?.line ?? 1, columns: new Map<AuctionResultColumnKey, number>() };
  for (const row of rows.slice(0, 20)) {
    const columns = new Map<AuctionResultColumnKey, number>();
    for (const cell of row.cells) {
      const column = resultColumnForTitle(cell.text);
      if (column && !columns.has(column.key)) columns.set(column.key, cell.columnIndex);
    }
    if (columns.size > best.columns.size) best = { line: row.line, columns };
    if (columns.size === RESULT_COLUMNS.length) return { line: row.line, columns };
  }
  const missingIndex = RESULT_COLUMNS.findIndex((column) => !best.columns.has(column.key));
  const expectedColumn = columnName(missingIndex < 0 ? 0 : missingIndex);
  throw fieldError("RESULT_COLUMN_MISSING", best.line, expectedColumn, "coluna obrigatória ausente");
}

function columnFor(header: { columns: Map<AuctionResultColumnKey, number> }, key: AuctionResultColumnKey): string {
  return columnName(header.columns.get(key) ?? RESULT_COLUMNS.findIndex((column) => column.key === key));
}

function parseResult(value: string, line: number, column: string): AuctionResultSheetRow["result"] {
  const normalized = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
  if (normalized === "vendido") return "SOLD";
  if (normalized === "sem lance") return "NO_BID";
  if (normalized === "nao pago") return "UNPAID";
  throw fieldError("RESULT_INVALID", line, column, "resultado inválido");
}

function decimalTextToCents(raw: string): bigint | null {
  const text = raw.trim().replace(/\s+/g, "");
  if (text === "") return null;
  if (/[eE]/.test(text)) return scientificDecimalToCents(text);
  const brazilian = text.includes(",");
  const normalized = brazilian
    ? (/^-?\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?$|^-?\d+(?:,\d{1,2})?$/.test(text) ? text.replace(/\./g, "").replace(",", ".") : "")
    : (/^-?\d+(?:\.\d{1,2})?$/.test(text) ? text : "");
  if (normalized === "") return null;
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
  return match[1] ? -cents : cents;
}

function normalizeExcelNumericMoney(raw: string): string {
  const match = /^(-?)(\d+)\.(\d{3,})$/.exec(raw);
  if (!match) return raw;
  const scale = 10n ** BigInt(match[3]!.length - 2);
  const unscaledCents = BigInt(`${match[2]}${match[3]}`);
  const nearestCents = (unscaledCents + scale / 2n) / scale;
  const distance = unscaledCents > nearestCents * scale
    ? unscaledCents - nearestCents * scale
    : nearestCents * scale - unscaledCents;
  if (distance * 1_000_000_000n > scale) return raw;
  const absolute = nearestCents;
  const normalized = `${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
  return match[1] ? `-${normalized}` : normalized;
}

function scientificDecimalToCents(value: string): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(value);
  if (!match) return null;
  const digits = `${match[2]}${match[3] ?? ""}`;
  const decimalPlaces = (match[3]?.length ?? 0) - Number(match[4]);
  if (!Number.isSafeInteger(decimalPlaces)) return null;
  let cents: bigint;
  if (decimalPlaces <= 2) cents = BigInt(digits) * (10n ** BigInt(2 - decimalPlaces));
  else {
    const divisor = 10n ** BigInt(decimalPlaces - 2);
    const integer = BigInt(digits);
    if (integer % divisor !== 0n) return null;
    cents = integer / divisor;
  }
  return match[1] ? -cents : cents;
}

function parseDateCell(cell: XlsxCell | undefined, line: number, column: string): string | null {
  if (!cell || cell.text.trim() === "") return null;
  if (cell.type === "date") return cell.text;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cell.text.trim());
  if (!match) throw fieldError("DATE_INVALID", line, column, "data inválida");
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw fieldError("DATE_INVALID", line, column, "data inválida");
  return iso;
}

function excelSerialToIso(raw: string, date1904: boolean, line: number, column: string): string {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) throw fieldError("DATE_INVALID", line, column, "data numérica inválida");
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) throw fieldError("DATE_INVALID", line, column, "data numérica inválida");
  const wholeDays = Math.floor(serial);
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(base + wholeDays * 86_400_000).toISOString().slice(0, 10);
}

function validCpfOrCnpj(value: string): boolean {
  if (value.length !== 11 && value.length !== 14) return false;
  if (/^(\d)\1+$/.test(value)) return false;
  const baseLength = value.length - 2;
  let candidate = value.slice(0, baseLength);
  for (let digit = 0; digit < 2; digit++) {
    let sum = 0;
    if (value.length === 11) {
      for (let index = 0; index < candidate.length; index++) sum += Number(candidate[index]) * (candidate.length + 1 - index);
      const remainder = (sum * 10) % 11;
      candidate += remainder === 10 ? "0" : String(remainder);
    } else {
      let weight = candidate.length - 7;
      for (const number of candidate) {
        sum += Number(number) * weight;
        weight = weight === 2 ? 9 : weight - 1;
      }
      const remainder = sum % 11;
      candidate += remainder < 2 ? "0" : String(11 - remainder);
    }
  }
  return candidate === value;
}

function digits(value: string): string { return value.replace(/\D/g, ""); }

function xmlAttributes(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of source.matchAll(/([:\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) result[match[1]!] = match[3] ?? match[4] ?? "";
  return result;
}

function textNodes(source: string): string {
  return [...source.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map((match) => decodeXml(match[1] ?? "")).join("");
}

function decodeXml(value: string): string {
  return value.replace(/&#(x[0-9a-f]+|\d+);|&(amp|lt|gt|quot|apos);/gi, (whole, numeric: string | undefined, named: string | undefined) => {
    if (numeric) {
      const codePoint = numeric[0]?.toLowerCase() === "x" ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
      return Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : whole;
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[named?.toLowerCase() ?? ""] ?? whole;
  });
}

function columnIndexFromName(name: string): number {
  let value = 0;
  for (const character of name) value = value * 26 + character.charCodeAt(0) - 64;
  return value - 1;
}

function columnName(index: number): string {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    value--;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result || "A";
}

function readUInt16(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 2 > buffer.length) throw corrupt();
  return buffer.readUInt16LE(offset);
}

function readUInt32(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 4 > buffer.length) throw corrupt();
  return buffer.readUInt32LE(offset);
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function fieldError(code: string, line: number, column: string, detail: string): XlsxResultError {
  return new XlsxResultError(code, line, column, `Erro na linha ${line}, coluna ${column}: ${detail}.`);
}

function locationMessage(code: string, line?: number, column?: string): string {
  const location = line ? ` na linha ${line}${column ? `, coluna ${column}` : ""}` : "";
  return `Erro ${code}${location}.`;
}

function tooLarge(): XlsxResultError {
  return new XlsxResultError("XLSX_TOO_LARGE", undefined, undefined, "Arquivo .xlsx grande demais após descompactar.");
}

function corrupt(): XlsxResultError {
  return new XlsxResultError("XLSX_CORRUPT", undefined, undefined, "Arquivo .xlsx corrompido.");
}
