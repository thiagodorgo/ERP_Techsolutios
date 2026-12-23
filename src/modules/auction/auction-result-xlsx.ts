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
  /** Última coluna aceita; o modelo tem 14 e sobra espaço para colunas do leiloeiro. */
  readonly maxColumns: number;
  readonly maxCells: number;
  readonly maxSharedStrings: number;
  /** Trabalho do arquivo inteiro, somado entre as partes: etiquetas, atributos e entidades (&amp;). */
  readonly maxMarks: number;
  readonly maxAttributes: number;
  readonly maxEntities: number;
}

export type XlsxCellType = "text" | "number" | "date" | "time" | "boolean" | "error";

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
  maxColumns: 512,
  maxCells: 200_000,
  maxSharedStrings: 200_000,
  // 5.000 linhas com as 14 colunas gastam por volta de 500 mil etiquetas, 250 mil atributos e poucas entidades.
  maxMarks: 1_000_000,
  maxAttributes: 1_000_000,
  maxEntities: 200_000,
};

/** Limites do próprio Excel. */
const EXCEL_MAX_ROW = 1_048_576;
const EXCEL_MAX_CELL_TEXT = 32_767;
const EXCEL_MAX_CELL_FORMATS = 65_536;
const MAX_NUMBER_FORMATS = 10_000;
const MAX_SHEETS = 1_000;
const MAX_RELATIONSHIPS = 10_000;
/** Menos de um trilhão de reais: até aqui o double do Excel ainda distingue a terceira casa decimal. */
const MAX_MONEY_INTEGER_DIGITS = 12;
const MAX_NUMBER_TEXT = 40;
const MAX_NUMBER_EXPONENT = 40;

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

  const budget: XmlBudget = { marks: limits.maxMarks, attributes: limits.maxAttributes, entities: limits.maxEntities };
  const workbook = parseWorkbook(requiredXml(files, "xl/workbook.xml"), budget);
  const date1904 = workbook.date1904;
  const relations = workbookRelationships(requiredXml(files, "xl/_rels/workbook.xml.rels"), budget);
  const sharedStrings = parseSharedStrings(optionalXml(files, "xl/sharedStrings.xml"), limits, budget);
  const styles = parseCellStyles(optionalXml(files, "xl/styles.xml"), budget);
  const sheets = workbook.sheets.filter((sheet) => sheet.visible);
  if (sheets.length === 0) throw new XlsxResultError("XLSX_NO_VISIBLE_SHEET", undefined, undefined, "Arquivo .xlsx sem planilha visível.");

  let best: XlsxRows | undefined;
  let bestScore = -1;
  const readParts = new Set<string>();
  // Um texto partilhado pode ser citado por milhares de células: a soma do que sai também tem teto.
  const textBudget = { remaining: limits.maxInflatedBytes };
  for (const sheet of sheets) {
    const target = relations.get(sheet.relationshipId);
    if (!target) throw corrupt();
    const path = relationshipTarget(target);
    if (readParts.has(path)) throw corrupt();
    readParts.add(path);
    const rows = parseWorksheet(requiredXml(files, path), path, { sharedStrings, styles, date1904, limits, textBudget, budget });
    if (!rows) continue;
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
    for (const column of RESULT_COLUMNS) {
      const cell = cells.get(header.columns.get(column.key)!);
      if (cell?.type === "error") throw fieldError("CELL_ERROR", row.line, cell.column, `a célula tem o erro ${excelErrorLabel(cell.raw)}`);
    }
    const getCell = (key: AuctionResultColumnKey): XlsxCell | undefined => cells.get(header.columns.get(key)!);
    const text = (key: AuctionResultColumnKey): string => getCell(key)?.text.trim() ?? "";
    const result = parseResult(text("result"), row.line, columnFor(header, "result"));
    const amountCell = getCell("saleAmount");
    let saleAmountCents: bigint | null = null;
    if (amountCell && amountCell.raw.trim() !== "") {
      if (amountCell.type !== "number" && amountCell.type !== "text") throw invalidMoney(amountCell);
      const cell = amountCell.type === "number" ? { ...amountCell, raw: normalizeExcelNumericMoney(amountCell.raw) ?? "" } : amountCell;
      const money = decimalTextToCents(cell.raw);
      if (money === null) throw invalidMoney(amountCell);
      saleAmountCents = money;
    }
    if (result === "SOLD" && saleAmountCents === null) throw fieldError("MONEY_REQUIRED", row.line, columnFor(header, "saleAmount"), "valor da venda obrigatório");

    const auctionDate = parseDateCell(getCell("auctionDate"), row.line, columnFor(header, "auctionDate"));
    const noticeDate = parseDateCell(getCell("noticeDate"), row.line, columnFor(header, "noticeDate"));
    const bidderName = text("bidderName");
    const bidderDocument = digits(text("bidderDocument"));
    if (getCell("bidderName")?.type === "boolean") throw fieldError("BIDDER_INVALID", row.line, columnFor(header, "bidderName"), "veio VERDADEIRO ou FALSO no lugar do nome do arrematante");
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
  let compressedTotal = 0;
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
    // Entradas sobrepostas fariam o mesmo trecho ser descompactado milhares de vezes.
    compressedTotal += compressedSize;
    if (compressedTotal > buffer.length) throw corrupt();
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

/**
 * Leitor de XML de passada única: a posição só anda para a frente e nada é procurado de novo do início.
 * Etiqueta sem fechamento, aninhamento indevido ou atributo quebrado param a leitura na hora.
 */
interface XmlBudget {
  marks: number;
  attributes: number;
  entities: number;
}

interface XmlHandlers {
  open?(path: readonly string[], attributes: ReadonlyMap<string, string>): void;
  close?(path: readonly string[]): void;
  /** Texto ainda cru: quem o usa decodifica com appendText, que para no teto. */
  text?(path: readonly string[], raw: string, literal: boolean): void;
  /** Linha da planilha em leitura, quando houver. */
  line?(): number | undefined;
}

const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();
const MAX_XML_DEPTH = 64;
const MAX_XML_ATTRIBUTES = 256;
/** Elementos que nunca contêm outro igual: achar um dentro do outro é falta de fechamento. */
const NEVER_SELF_NESTED = new Set(["row", "c", "v", "f", "is", "si", "t", "r", "sheetData", "sheets", "sheet", "xf", "cellXfs", "numFmt", "numFmts", "Relationship"]);

function walkXml(xml: string, part: string, budget: XmlBudget, handlers: XmlHandlers): void {
  const path: string[] = [];
  const fullNames: string[] = [];
  let prefix = "";
  let rootSeen = false;
  let position = 0;
  const fail = (detail: string, offset: number): never => { throw malformedXml(detail, part, xml, offset, handlers.line?.()); };

  for (;;) {
    const start = xml.indexOf("<", position);
    const textEnd = start < 0 ? xml.length : start;
    if (textEnd > position && path.length > 0) handlers.text?.(path, xml.slice(position, textEnd), false);
    if (start < 0) break;
    if (--budget.marks < 0) throw tooComplex(handlers.line?.());

    if (xml.startsWith("<!--", start) || xml.startsWith("<?", start)) {
      const terminator = xml[start + 1] === "?" ? "?>" : "-->";
      const end = xml.indexOf(terminator, start + 2);
      if (end < 0) fail("comentário ou instrução sem fechamento", start);
      position = end + terminator.length;
      continue;
    }
    if (xml.startsWith("<![CDATA[", start)) {
      const end = xml.indexOf("]]>", start);
      if (end < 0) fail("bloco de texto sem fechamento", start);
      if (path.length > 0) handlers.text?.(path, xml.slice(start + 9, end), true);
      position = end + 3;
      continue;
    }
    if (xml[start + 1] === "/") {
      const end = xml.indexOf(">", start);
      const open = fullNames[fullNames.length - 1];
      if (open === undefined) fail("fechamento sem abertura", start);
      if (end < 0 || xml.slice(start + 2, end).trimEnd() !== open) fail(`etiqueta <${path[path.length - 1]}> sem fechamento`, start);
      handlers.close?.(path);
      path.pop();
      fullNames.pop();
      position = end + 1;
      continue;
    }

    const nameEnd = skipXml(xml, start + 1, XML_NAME);
    const fullName = xml.slice(start + 1, nameEnd);
    if (fullName === "" || fullName.length > 100) fail("etiqueta inválida", start);
    if (path.length === 0) {
      if (rootSeen) fail("mais de um elemento principal", start);
      rootSeen = true;
      prefix = fullName.slice(0, fullName.indexOf(":") + 1);
    }
    // Nome de outro vocabulário nunca se confunde com o da planilha.
    const name = prefix === "" ? (fullName.includes(":") ? `:${fullName}` : fullName) : fullName.startsWith(prefix) ? fullName.slice(prefix.length) : `:${fullName}`;
    if (NEVER_SELF_NESTED.has(name) && path[path.length - 1] === name) fail(`etiqueta <${name}> sem fechamento`, start);
    if (path.length >= MAX_XML_DEPTH) fail("etiquetas aninhadas demais", start);

    let attributes: Map<string, string> | undefined;
    let cursor = nameEnd;
    let selfClosing = false;
    for (;;) {
      const next = skipXml(xml, cursor, XML_SPACE);
      if (xml[next] === ">") { position = next + 1; break; }
      if (xml[next] === "/" && xml[next + 1] === ">") { selfClosing = true; position = next + 2; break; }
      const attributeEnd = skipXml(xml, next, XML_NAME);
      const equals = skipXml(xml, attributeEnd, XML_SPACE);
      const opening = skipXml(xml, equals + 1, XML_SPACE);
      const quote = xml[opening];
      if (next === cursor || attributeEnd === next || xml[equals] !== "=" || (quote !== '"' && quote !== "'")) fail(`etiqueta <${name}> sem fechamento`, start);
      const closing = xml.indexOf(quote!, opening + 1);
      if (closing < 0) fail(`etiqueta <${name}> sem fechamento`, start);
      attributes ??= new Map();
      const attribute = xml.slice(next, attributeEnd);
      if (--budget.attributes < 0) throw tooComplex(handlers.line?.());
      if (attribute.length > 100 || attributes.has(attribute) || attributes.size >= MAX_XML_ATTRIBUTES) fail(`atributos inválidos na etiqueta <${name}>`, start);
      const value = decodeXml(xml.slice(opening + 1, closing), EXCEL_MAX_CELL_TEXT, budget, handlers.line?.());
      if (value === undefined) fail(`atributo longo demais na etiqueta <${name}>`, start);
      attributes.set(attribute, value!);
      cursor = closing + 1;
    }

    path.push(name);
    handlers.open?.(path, attributes ?? NO_ATTRIBUTES);
    if (selfClosing) {
      handlers.close?.(path);
      path.pop();
    } else fullNames.push(fullName);
  }
  if (path.length > 0) fail(`etiqueta <${path[path.length - 1]}> sem fechamento`, xml.length);
  if (!rootSeen) throw corrupt();
}

const XML_NAME = /[^\s=/<>"']*/y;
const XML_SPACE = /\s*/y;

function skipXml(xml: string, from: number, pattern: RegExp): number {
  pattern.lastIndex = from;
  pattern.test(xml);
  return Math.max(from, pattern.lastIndex);
}

function tooComplex(line?: number): XlsxResultError {
  return new XlsxResultError("XLSX_TOO_COMPLEX", line, undefined, "Arquivo .xlsx tem conteúdo demais para uma planilha de resultado. Copie só as linhas para uma planilha nova e salve como .xlsx.");
}

/** Conteúdo em outro vocabulário, ou em bloco alternativo, não se pula em silêncio: poderia ser uma célula. */
function unsupportedStructure(line?: number): XlsxResultError {
  const where = line === undefined ? "" : ` perto da linha ${line}`;
  return new XlsxResultError("XLSX_UNSUPPORTED_STRUCTURE", line, undefined, `A planilha tem conteúdo gravado num formato que não é lido${where}. Abra no Excel e salve de novo como .xlsx.`);
}

const localName = (name: string): string => name.slice(name.lastIndexOf(":") + 1);

function malformedXml(detail: string, part: string, xml: string, offset: number, line: number | undefined): XlsxResultError {
  if (line !== undefined) return new XlsxResultError("XLSX_MALFORMED_XML", line, undefined, `Arquivo .xlsx corrompido: ${detail} na linha ${line} da planilha.`);
  let partLine = 1;
  for (let at = xml.indexOf("\n"); at >= 0 && at < offset; at = xml.indexOf("\n", at + 1)) partLine++;
  return new XlsxResultError("XLSX_MALFORMED_XML", undefined, undefined, `Arquivo .xlsx corrompido: ${detail} na linha ${partLine} de ${part}.`);
}

function workbookRelationships(xml: string, budget: XmlBudget): Map<string, string> {
  const result = new Map<string, string>();
  walkXml(xml, "xl/_rels/workbook.xml.rels", budget, {
    open(path, attributes) {
      if (path.length !== 2 || path[0] !== "Relationships" || path[1] !== "Relationship") return;
      const id = attributes.get("Id");
      const target = attributes.get("Target");
      if (!id || !target || result.has(id)) throw corrupt();
      result.set(id, target);
      if (result.size > MAX_RELATIONSHIPS) throw tooComplex();
    },
  });
  return result;
}

function parseWorkbook(xml: string, budget: XmlBudget): { date1904: boolean; sheets: { name: string; relationshipId: string; visible: boolean }[] } {
  const sheets: { name: string; relationshipId: string; visible: boolean }[] = [];
  let date1904 = false;
  walkXml(xml, "xl/workbook.xml", budget, {
    open(path, attributes) {
      if (path[0] !== "workbook") throw corrupt();
      if (path.length === 2 && path[1] === "workbookPr") date1904 = /^(?:1|true)$/i.test(attributes.get("date1904") ?? "");
      if (path.length !== 3 || path[1] !== "sheets") return;
      if (path[2] !== "sheet") throw unsupportedStructure();
      const name = attributes.get("name");
      if (sheets.length >= MAX_SHEETS) throw tooComplex();
      const relationshipId = [...attributes].find(([key]) => key.endsWith(":id"))?.[1];
      if (!name || !relationshipId) throw corrupt();
      const state = attributes.get("state");
      sheets.push({ name, relationshipId, visible: !state || state === "visible" });
    },
  });
  return { date1904, sheets };
}

function relationshipTarget(target: string): string {
  const normalized = target.replace(/\\/g, "/").replace(/^\//, "");
  const path = normalized.startsWith("xl/") ? normalized : `xl/${normalized}`;
  assertEntryName(path);
  return path;
}

function parseSharedStrings(xml: string | undefined, limits: XlsxLimits, budget: XmlBudget): string[] {
  if (!xml) return [];
  const result: string[] = [];
  let current = "";
  walkXml(xml, "xl/sharedStrings.xml", budget, {
    open(path) {
      if (path[0] !== "sst") throw corrupt();
      if (path.length === 2 && path[1] !== "si" && path[1] !== "extLst") throw unsupportedStructure();
      if (path[1] === "si") assertTextStructure(path, 2);
      if (path.length !== 2 || path[1] !== "si") return;
      if (result.length >= limits.maxSharedStrings) throw new XlsxResultError("XLSX_TOO_MANY_TEXTS", undefined, undefined, "Arquivo .xlsx excede o limite de textos.");
      current = "";
    },
    text(path, raw, literal) {
      if (path[1] === "si" && isTextNode(path, 2)) current = appendText(current, raw, literal, budget);
    },
    // Todo <si>, mesmo vazio, ocupa a sua posição: as células citam o texto pelo número de ordem.
    close(path) {
      if (path.length === 2 && path[1] === "si") result.push(current);
    },
  });
  return result;
}

/** Só <t> e <r><t> são texto da célula; a leitura fonética (<rPh>) não é. */
function isTextNode(path: readonly string[], base: number): boolean {
  return (path.length === base + 1 && path[base] === "t")
    || (path.length === base + 2 && path[base] === "r" && path[base + 1] === "t");
}

/** Dentro de um texto só cabem os elementos do próprio formato; qualquer outro poderia esconder parte dele. */
function assertTextStructure(path: readonly string[], base: number, line?: number): void {
  const name = path[path.length - 1]!;
  if (path.length === base + 1 && !["t", "r", "rPh", "phoneticPr"].includes(name)) throw unsupportedStructure(line);
  if (path.length === base + 2 && path[base] === "r" && name !== "t" && name !== "rPr") throw unsupportedStructure(line);
  if (path.length > base + 1 && path[path.length - 2] === "t") throw unsupportedStructure(line);
}

/** Decodifica só até o teto de uma célula: o excesso é recusado antes de existir na memória. */
function appendText(current: string, raw: string, literal: boolean, budget: XmlBudget, line?: number, column?: string): string {
  const room = EXCEL_MAX_CELL_TEXT - current.length;
  const value = literal ? (raw.length > room ? undefined : raw) : decodeXml(raw, room, budget, line);
  if (value === undefined) {
    throw new XlsxResultError("XLSX_TEXT_TOO_LONG", line, column, `Arquivo .xlsx tem texto longo demais${line === undefined ? "" : ` na linha ${line}, coluna ${column}`}.`);
  }
  return current + value;
}

type TemporalFormat = "date" | "time" | undefined;

function parseCellStyles(xml: string | undefined, budget: XmlBudget): TemporalFormat[] | undefined {
  if (!xml) return undefined;
  const custom = new Map<number, string>();
  const formatIds: number[] = [];
  walkXml(xml, "xl/styles.xml", budget, {
    open(path, attributes) {
      if (path[0] !== "styleSheet") throw corrupt();
      const name = path[path.length - 1]!;
      if (path.length === 2 && name.startsWith(":") && ["cellXfs", "numFmts"].includes(localName(name))) throw unsupportedStructure();
      if (path.length !== 3) return;
      if (path[1] === "numFmts") {
        if (name !== "numFmt") throw unsupportedStructure();
        custom.set(Number(attributes.get("numFmtId")), attributes.get("formatCode") ?? "");
      } else if (path[1] === "cellXfs") {
        if (name !== "xf") throw unsupportedStructure();
        formatIds.push(Number(attributes.get("numFmtId") ?? 0));
      }
      if (custom.size > MAX_NUMBER_FORMATS || formatIds.length > EXCEL_MAX_CELL_FORMATS) throw tooComplex();
    },
  });
  const customKinds = new Map([...custom].map(([id, format]) => [id, temporalFormat(format)] as const));
  return formatIds.map((id) => BUILTIN_TIME_FORMATS.has(id) ? "time" : BUILTIN_DATE_FORMATS.has(id) ? "date" : customKinds.get(id));
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

const BUILTIN_TIME_FORMATS = new Set([18, 19, 20, 21, 45, 46, 47]);

/** Lê o código do formato uma vez, pulando o que é literal, e diz se ele mostra data ou hora. */
function temporalFormat(format: string): TemporalFormat {
  let hasDate = false;
  let hasMonthOrMinute = false;
  let hasTime = false;
  for (let index = 0; index < format.length; index++) {
    const character = format[index]!.toLowerCase();
    if (character === "\\" || character === "_" || character === "*") index++;
    else if (character === '"' || character === "[") {
      const end = format.indexOf(character === "[" ? "]" : '"', index + 1);
      if (end < 0) break;
      if (character === "[" && /^(?:h+|m+|s+)$/i.test(format.slice(index + 1, end))) hasTime = true;
      index = end;
    } else if (character === "d" || character === "y") hasDate = true;
    else if (character === "m") hasMonthOrMinute = true;
    else if (character === "h" || character === "s") hasTime = true;
  }
  if (hasDate) return "date";
  if (hasTime) return "time";
  return hasMonthOrMinute ? "date" : undefined;
}

interface WorksheetContext {
  readonly sharedStrings: readonly string[];
  readonly styles: readonly TemporalFormat[] | undefined;
  readonly date1904: boolean;
  readonly limits: XlsxLimits;
  readonly textBudget: { remaining: number };
  readonly budget: XmlBudget;
}

interface CellDraft {
  readonly column: string;
  readonly columnIndex: number;
  readonly line: number;
  readonly type: string;
  readonly style: number;
  value: string;
  inline: string;
  hasValue: boolean;
  hasFormula: boolean;
}

/** Devolve undefined quando a aba não é uma planilha de células (gráfico, por exemplo). */
function parseWorksheet(xml: string, part: string, context: WorksheetContext): XlsxRow[] | undefined {
  const { limits } = context;
  const rows: XlsxRow[] = [];
  const state: { line: number; cells: XlsxCell[]; cell: CellDraft | undefined; cellCount: number; dataRows: number; worksheet: boolean } = {
    line: 0, cells: [], cell: undefined, cellCount: 0, dataRows: 0, worksheet: true,
  };
  walkXml(xml, part, context.budget, {
    line: () => state.line || undefined,
    open(path, attributes) {
      if (path.length === 1) state.worksheet = path[0] === "worksheet";
      if (!state.worksheet) return;
      const name = path[path.length - 1]!;
      if (path[1] !== "sheetData") {
        if (name === "row" || name === "c" || localName(name) === "sheetData") throw unsupportedStructure(state.line || undefined);
        return;
      }
      if (path.length === 3) {
        if (name !== "row") throw unsupportedStructure(state.line || undefined);
        state.line = rowNumber(attributes.get("r"), state.line);
        state.cells = [];
      } else if (path.length === 4) {
        if (name === "extLst") return;
        if (name !== "c") throw unsupportedStructure(state.line);
        state.cellCount++;
        if (state.cellCount > limits.maxCells) throw new XlsxResultError("XLSX_TOO_MANY_CELLS", state.line, undefined, "Arquivo .xlsx excede o limite de células.");
        state.cell = startCell(attributes, state.line, state.cells[state.cells.length - 1]?.columnIndex ?? -1, limits);
      } else if (state.cell && path[4] === "is" && path.length > 5) {
        assertTextStructure(path, 5, state.line);
      } else if (state.cell && path.length === 6 && path[4] !== "extLst") {
        throw unsupportedStructure(state.line);
      } else if (path.length === 5 && state.cell) {
        if (!["v", "f", "is", "extLst"].includes(name)) throw unsupportedStructure(state.line);
        if (name === "f") state.cell.hasFormula = true;
        if (name === "v") {
          if (state.cell.hasValue) throw corrupt();
          state.cell.hasValue = true;
        }
      }
    },
    text(path, raw, literal) {
      const cell = state.cell;
      if (!cell) return;
      if (path.length === 5 && path[4] === "v") cell.value = appendText(cell.value, raw, literal, context.budget, cell.line, cell.column);
      else if (path[4] === "is" && isTextNode(path, 5)) cell.inline = appendText(cell.inline, raw, literal, context.budget, cell.line, cell.column);
    },
    close(path) {
      if (!state.worksheet || path[1] !== "sheetData") return;
      if (path.length === 4 && state.cell) {
        const cell = finishCell(state.cell, context);
        state.cell = undefined;
        context.textBudget.remaining -= cell.text.length;
        if (context.textBudget.remaining < 0) throw tooLarge();
        state.cells.push(cell);
      } else if (path.length === 3 && state.cells.length > 0) {
        state.dataRows++;
        // O limite é de veículos: o que vem até a linha dos títulos não conta.
        if (rows.length < HEADER_ROWS && titleCount(state.cells) === RESULT_COLUMNS.length) state.dataRows = 0;
        if (state.dataRows > limits.maxRows) throw new XlsxResultError("XLSX_TOO_MANY_ROWS", state.line, undefined, "Arquivo .xlsx excede o limite de linhas.");
        rows.push({ line: state.line, cells: state.cells });
      }
    },
  });
  return state.worksheet ? rows : undefined;
}

/** O número da linha é o da planilha (atributo r); linha sem ele vem logo depois da anterior. */
function rowNumber(reference: string | undefined, previous: number): number {
  if (reference !== undefined && !/^\d{1,7}$/.test(reference)) throw corrupt();
  const line = reference === undefined ? previous + 1 : Number(reference);
  if (line <= previous || line > EXCEL_MAX_ROW) throw corrupt();
  return line;
}

function startCell(attributes: ReadonlyMap<string, string>, line: number, previousColumn: number, limits: XlsxLimits): CellDraft {
  const position = /^([A-Z]{1,3})(\d{1,7})$/i.exec(attributes.get("r") ?? "");
  // Célula repetida, fora de ordem ou de outra linha: não há como saber qual vale.
  if (!position || Number(position[2]) !== line) throw corrupt();
  const column = position[1]!.toUpperCase();
  const columnIndex = columnIndexFromName(column);
  if (columnIndex <= previousColumn) throw corrupt();
  if (columnIndex >= limits.maxColumns) throw new XlsxResultError("XLSX_TOO_MANY_COLUMNS", line, column, `Arquivo .xlsx excede o limite de colunas na linha ${line}.`);
  const style = attributes.get("s") ?? "0";
  if (!/^\d{1,6}$/.test(style)) throw corrupt();
  return { column, columnIndex, line, type: attributes.get("t") ?? "n", style: Number(style), value: "", inline: "", hasValue: false, hasFormula: false };
}

function finishCell(draft: CellDraft, context: WorksheetContext): XlsxCell {
  const { column, columnIndex, line, type, value } = draft;
  const cell = (cellType: XlsxCellType, raw: string, text = raw): XlsxCell => ({ column, columnIndex, line, type: cellType, raw, text });
  // Fórmula de texto pode ter resultado vazio de verdade; nas demais, vazio é resultado que não foi salvo.
  if (draft.hasFormula && (!draft.hasValue || (value === "" && type !== "str"))) {
    throw fieldError("FORMULA_WITHOUT_RESULT", line, column, "fórmula sem resultado salvo");
  }
  if (type === "inlineStr") return cell("text", draft.inline);
  if (type === "str" || !draft.hasValue) return cell("text", value);
  if (type === "s") {
    const shared = /^\d{1,9}$/.test(value) ? context.sharedStrings[Number(value)] : undefined;
    if (shared === undefined) throw corrupt();
    return cell("text", shared);
  }
  if (type === "b") {
    if (!/^(?:[01]|true|false)$/.test(value)) throw corrupt();
    return cell("boolean", value, value === "1" || value === "true" ? "TRUE" : "FALSE");
  }
  if (type === "e") return cell("error", value);
  if (type === "d") {
    const iso = value.slice(0, 10);
    if (!isIsoDate(iso) || !/^(?:T[\d:.]*Z?)?$/.test(value.slice(10))) throw fieldError("DATE_INVALID", line, column, "data inválida; escreva dd/mm/aaaa");
    return cell("date", value, iso);
  }
  if (type !== "n") throw corrupt();
  const raw = value.trim();
  if (raw === "") return cell("text", "");
  if (raw.length > MAX_NUMBER_TEXT || !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) throw fieldError("NUMBER_INVALID", line, column, "número inválido");
  if (draft.style > 0 && (!context.styles || draft.style >= context.styles.length)) throw corrupt();
  const temporal = context.styles?.[draft.style];
  if (temporal === "date") return cell("date", raw, excelSerialToIso(raw, context.date1904, line, column));
  return cell(temporal ?? "number", raw);
}

const HEADER_ROWS = 20;

function titleCount(cells: readonly XlsxCell[]): number {
  return new Set(cells.map((cell) => resultColumnForTitle(cell.text)?.key).filter(Boolean)).size;
}

function headerScore(rows: readonly XlsxRow[]): number {
  return rows.slice(0, HEADER_ROWS).reduce((best, row) => Math.max(best, titleCount(row.cells)), 0);
}

function findHeader(rows: readonly XlsxRow[]): { line: number; columns: Map<AuctionResultColumnKey, number> } {
  let best = { line: rows[0]?.line ?? 1, columns: new Map<AuctionResultColumnKey, number>() };
  for (const row of rows.slice(0, HEADER_ROWS)) {
    const columns = new Map<AuctionResultColumnKey, number>();
    let repeated: XlsxCell | undefined;
    for (const cell of row.cells) {
      const column = resultColumnForTitle(cell.text);
      if (!column) continue;
      if (columns.has(column.key)) repeated ??= cell;
      else columns.set(column.key, cell.columnIndex);
    }
    if (repeated && columns.size === RESULT_COLUMNS.length) {
      throw fieldError("RESULT_COLUMN_REPEATED", row.line, repeated.column, "título repetido; deixe só uma coluna com esse título");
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

/** Um único número, em formato brasileiro ou com ponto decimal e até duas casas. O que deixa dúvida é recusado. */
function decimalTextToCents(raw: string): bigint | null {
  let text = raw.trim();
  if (text.length > MAX_NUMBER_TEXT) return null;
  // Com R$ na frente, só o formato brasileiro com os centavos escritos: "R$ 1.234" ainda deixa dúvida.
  const currency = /^(-?)R\$[ \u00a0]*(-?)((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})$/i.exec(text);
  if (currency) {
    if (currency[1] && currency[2]) return null;
    text = `${currency[1]}${currency[2]}${currency[3]}`;
  }
  // Espaço só separa milhar em grupos de três e com os centavos escritos: "10 200" pode ser dois números.
  const match = /^(-?)(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))$/.exec(text)
    ?? /^(-?)(\d{1,3}(?:([ \u00a0\u202f])\d{3})(?:\3\d{3})*),(\d{2})$/.exec(text)
    ?? /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const integer = match[2]!.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (integer.length > MAX_MONEY_INTEGER_DIGITS) return null;
  const cents = BigInt(integer) * 100n + BigInt((match[4] ?? match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

/**
 * Número do Excel em reais com exatamente duas casas, ou null se não for dinheiro. Só contas inteiras.
 *
 * O Excel guarda o double mais próximo e o escreve com 17 algarismos: 611073,57 vira 611073.56999999995.
 * O desvio de gravar é de até um ulp, e o de uma conta simples (preço × taxa), de mais um. A tolerância é
 * de 2 ulp do próprio valor, com piso de 1e-11 real: abaixo de um trilhão isso é menos de um quarto de
 * milésimo de real, então uma terceira casa digitada nunca passa.
 */
function normalizeExcelNumericMoney(raw: string): string | null {
  // Tamanho e expoente são conferidos antes de qualquer conta: 1E300000000 nunca vira BigInt.
  if (raw.length > MAX_NUMBER_TEXT) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?$/.exec(raw);
  if (!match) return null;
  const exponent = Number(match[4] ?? 0);
  if (Math.abs(exponent) > MAX_NUMBER_EXPONENT) return null;
  const decimals = (match[3]?.length ?? 0) - exponent;
  const scale = Math.max(decimals, 2);
  const unscaled = BigInt(`${match[2]}${match[3] ?? ""}`) * 10n ** BigInt(scale - decimals);
  const one = 10n ** BigInt(scale);
  if (unscaled >= one * 10n ** BigInt(MAX_MONEY_INTEGER_DIGITS)) return null;
  const cent = one / 100n;
  const cents = (unscaled + cent / 2n) / cent;
  const distance = unscaled > cents * cent ? unscaled - cents * cent : cents * cent - unscaled;
  const integer = unscaled / one;
  const integerBits = integer === 0n ? 0 : integer.toString(2).length;
  const isDoubleNoise = distance * 100_000_000_000n <= one || distance * 2n ** BigInt(52 - integerBits) <= one;
  if (!isDoubleNoise) return null;
  return `${match[1]}${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

/** Diz o que veio na célula sem repetir o conteúdo dela. */
function invalidMoney(cell: XlsxCell): XlsxResultError {
  const text = cell.raw.trim();
  let found = "um texto que não é um valor em reais";
  if (cell.type === "date" || /^\d{1,4}[/-]\d{1,2}[/-]\d{1,4}$/.test(text.slice(0, 20))) found = "uma data";
  else if (cell.type === "time") found = "uma hora";
  else if (cell.type === "boolean") found = "VERDADEIRO ou FALSO";
  else if (cell.type === "number") found = "um número com mais de duas casas decimais ou fora do limite";
  else if (/[\r\n]/.test(text)) found = "um texto com quebra de linha";
  else if (/\d\s+\d/.test(text.slice(0, 200))) found = "mais de um número";
  return fieldError("INVALID_MONEY", cell.line, cell.column, `valor monetário inválido: veio ${found}; escreva 1234,56`);
}

const EXCEL_ERRORS: Readonly<Record<string, string>> = {
  "#N/A": "#N/D", "#REF!": "#REF!", "#VALUE!": "#VALOR!", "#DIV/0!": "#DIV/0!", "#NAME?": "#NOME?", "#NUM!": "#NÚM!", "#NULL!": "#NULO!",
};

function excelErrorLabel(raw: string): string {
  return Object.hasOwn(EXCEL_ERRORS, raw) ? EXCEL_ERRORS[raw]! : "do Excel";
}

function parseDateCell(cell: XlsxCell | undefined, line: number, column: string): string | null {
  if (!cell || cell.text.trim() === "") return null;
  if (cell.type === "date") return cell.text;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cell.text.trim());
  const iso = match ? `${match[3]}-${match[2]}-${match[1]}` : "";
  if (!isIsoDate(iso)) throw fieldError("DATE_INVALID", line, column, "data inválida; escreva dd/mm/aaaa");
  return iso;
}

function isIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const date = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
}

function excelSerialToIso(raw: string, date1904: boolean, line: number, column: string): string {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) throw fieldError("DATE_INVALID", line, column, "data inválida; escreva dd/mm/aaaa");
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) throw fieldError("DATE_INVALID", line, column, "data inválida; escreva dd/mm/aaaa");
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

const XML_ENTITY = /&(?:#(x[0-9a-f]{1,8}|\d{1,8})|(amp|lt|gt|quot|apos));/iy;
const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Troca as entidades aos poucos e devolve undefined assim que o resultado passaria de `room` caracteres. */
function decodeXml(raw: string, room: number, budget: XmlBudget, line?: number): string | undefined {
  let result = "";
  let position = 0;
  for (;;) {
    const ampersand = raw.indexOf("&", position);
    const end = ampersand < 0 ? raw.length : ampersand;
    if (result.length + end - position > room) return undefined;
    result += raw.slice(position, end);
    if (ampersand < 0) return result;
    if (--budget.entities < 0) throw tooComplex(line);
    XML_ENTITY.lastIndex = ampersand;
    const match = XML_ENTITY.exec(raw);
    const codePoint = match?.[1] === undefined ? -1 : /^x/i.test(match[1]) ? Number.parseInt(match[1].slice(1), 16) : Number.parseInt(match[1], 10);
    result += match?.[2] !== undefined ? NAMED_ENTITIES[match[2].toLowerCase()]!
      : codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint)
        : match?.[0] ?? "&";
    position = ampersand + (match?.[0].length ?? 1);
    if (result.length > room) return undefined;
  }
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

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[index]!) & 0xff]!;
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
