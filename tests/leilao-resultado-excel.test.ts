import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { type AuctionResultColumnKey, RESULT_COLUMNS } from "../src/modules/auction/auction-result-columns.js";
import {
  parseResultSheet,
  readXlsx,
  type XlsxLimits,
  XlsxResultError,
} from "../src/modules/auction/auction-result-xlsx.js";
import { buildXlsx, zipStored } from "../src/modules/reports/report.export.js";

const FIXTURES = new URL("./fixtures/leilao-excel/", import.meta.url);
const headers = RESULT_COLUMNS.map((column) => column.title);

function parse(buffer: Buffer, limits?: Partial<XlsxLimits>) {
  return parseResultSheet(readXlsx(buffer, limits));
}

function minimalXlsx(sheet: string, extra: Record<string, string> = {}, workbookAttributes = ""): Buffer {
  return zipStored({
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ${workbookAttributes}><sheets><sheet name="Resultado" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": sheet,
    ...extra,
  });
}

function inlineSheet(rows: readonly (readonly string[])[]): string {
  const body = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => {
    const ref = `${String.fromCharCode(65 + columnIndex)}${rowIndex + 1}`;
    return `<c r="${ref}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`;
  }).join("")}</row>`).join("");
  return `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function xml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function oneDeflatedFile(name: string, text: string): Buffer {
  const fileName = Buffer.from(name);
  const data = Buffer.from(text);
  const compressed = deflateRawSync(data);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(fileName.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fileName.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fileName.length, 12); end.writeUInt32LE(local.length + fileName.length + compressed.length, 16);
  return Buffer.concat([local, fileName, compressed, central, fileName, end]);
}

test("T-E11 excel: leitura exata do resultado", () => {
  const generated = buildXlsx(headers, [[
    "001", "ABC1D23", "9BWZZZ377VT004251", "12345678901", "Sedan", "Vendido",
    "1.234,56", "01/12/2026", "Comprador Exemplo", "52998224725", "NF-9", "ED-9", "02/12/2026", "ok",
  ]]);
  const roundTrip = parse(generated);
  assert.equal(roundTrip.length, 1);
  assert.equal(roundTrip[0]?.lot, "001");
  assert.equal(roundTrip[0]?.saleAmountCents, 123456n);
  assert.equal(roundTrip[0]?.auctionDate, "2026-12-01");

  const excel1900 = parse(readFileSync(new URL("excel-resultado-1900.xlsx", FIXTURES)));
  assert.equal(excel1900.length, 2, "linha inteiramente vazia deve ser ignorada");
  assert.deepEqual(excel1900.map((row) => row.lot), ["001", "002"]);
  assert.equal(excel1900[0]?.saleAmountCents, 123456n, "numero do Excel deve fechar em centavos exatos");
  assert.equal(excel1900[0]?.auctionDate, "2026-12-01");
  assert.equal(excel1900[0]?.noticeDate, "2026-12-02");
  assert.equal(excel1900[1]?.saleAmountCents, 123456n, "texto brasileiro deve aceitar ponto de milhar e virgula");

  const excel1904 = parse(readFileSync(new URL("excel-resultado-1904.xlsx", FIXTURES)));
  assert.equal(excel1904[0]?.lot, "003");
  assert.equal(excel1904[0]?.saleAmountCents, 1020n);
  assert.equal(excel1904[0]?.auctionDate, "2026-12-02", "base de datas 1904 deve ser respeitada");
});

test("T-E11 informa linha e coluna sem repetir valor invalido", () => {
  const row = ["001", "ABC1D23", "", "", "Carro", "Vendido", "12.345", "01/12/2026", "Nome", "52998224725", "", "", "", ""];
  assert.throws(
    () => parse(minimalXlsx(inlineSheet([headers, row]))),
    (error: unknown) => error instanceof XlsxResultError
      && error.line === 2
      && error.column === "G"
      && !error.message.includes("12.345"),
  );
});

test("T-E11 coluna fora de ordem: cabecalho invertido mapeia pelo titulo", () => {
  const values = [
    "001", "ABC1D23", "9BWZZZ377VT004251", "12345678901", "Sedan", "Vendido",
    "1.234,56", "01/12/2026", "Comprador Exemplo", "52998224725", "NF-9", "ED-9", "02/12/2026", "ok",
  ];
  const reversed = parse(minimalXlsx(inlineSheet([[...headers].reverse(), [...values].reverse()])));
  assert.equal(reversed.length, 1);
  assert.equal(reversed[0]?.lot, "001", "lote fica na ultima coluna e deve ser achado pelo titulo");
  assert.equal(reversed[0]?.saleAmountCents, 123456n);
  assert.equal(reversed[0]?.auctionDate, "2026-12-01");
  assert.equal(reversed[0]?.noticeDate, "2026-12-02");
  assert.equal(reversed[0]?.plate, "ABC1D23");
  assert.equal(reversed[0]?.bidderDocument, "52998224725");
});

test("T-E12 excel: arquivo hostil e recusado", () => {
  assert.throws(() => readXlsx(Buffer.alloc(1_048_577)), /xlsx.*1 mb/i);
  assert.throws(() => readXlsx(Buffer.from("texto;separado;por;ponto-e-virgula")), /\.xlsx/i);
  assert.throws(
    () => readXlsx(Buffer.from("Lote,Placa,Chassi,Renavam,Veiculo,Resultado\n001,ABC1D23,9BWZZZ377VT004251,12345678901,Sedan,Vendido")),
    (error: unknown) => error instanceof XlsxResultError && error.code === "XLSX_REQUIRED" && /\.csv/i.test(error.message),
    "csv separado por virgula deve ser recusado com mensagem clara",
  );
  assert.throws(() => readXlsx(Buffer.from("d0cf11e0a1b11ae1", "hex")), /salve como \.xlsx, sem senha/i);
  assert.throws(() => readXlsx(Buffer.from("PK\x03\x04corrompido", "binary")), /xlsx.*corrompido/i);

  const entity = minimalXlsx(`<?xml version="1.0"?><!DOCTYPE worksheet [<!ENTITY x "segredo">]><worksheet><sheetData/></worksheet>`);
  assert.throws(() => readXlsx(entity), /doctype|entity/i);

  const doctypeOnly = minimalXlsx(`<?xml version="1.0"?><!DOCTYPE worksheet SYSTEM "hostil.dtd"><worksheet><sheetData/></worksheet>`);
  assert.throws(() => readXlsx(doctypeOnly), /doctype/i);

  const entityOnly = minimalXlsx(`<?xml version="1.0"?><worksheet><sheetData/></worksheet><!-- <!ENTITY sozinha -->`);
  assert.throws(() => readXlsx(entityOnly), /entity/i);

  const formulaWithoutCachedValue = minimalXlsx(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>1+1</f></c></row></sheetData></worksheet>`);
  assert.throws(() => readXlsx(formulaWithoutCachedValue), /linha 1.*coluna A.*f.rmula.*resultado/i);

  const bomb = oneDeflatedFile("xl/sharedStrings.xml", `<sst>${"A".repeat(10_000)}</sst>`);
  assert.throws(() => readXlsx(bomb, { maxInflatedBytes: 500 }), /xlsx.*grande/i);
});

test("T-E12 limita linhas e recusa coluna ausente com localizacao", () => {
  const manyRows = Array.from({ length: 4 }, (_, index) => [`${index}`]);
  assert.throws(() => readXlsx(minimalXlsx(inlineSheet(manyRows)), { maxRows: 3 }), /xlsx.*linhas/i);

  const incompleteHeaders = headers.filter((title) => title !== "Valor da venda");
  assert.throws(
    () => parse(minimalXlsx(inlineSheet([incompleteHeaders]))),
    (error: unknown) => error instanceof XlsxResultError && error.line === 1 && error.column === "G",
  );
});

// ---------------------------------------------------------------------------
// Conserto da junta 1 do PR #1126: cada caso abaixo nasceu vermelho no head julgado.
// ---------------------------------------------------------------------------

type CellSpec = string | { readonly t?: string; readonly v?: string; readonly s?: number; readonly inner?: string };
type RowSpec = Partial<Record<AuctionResultColumnKey, CellSpec>>;

const SOLD_ROW: RowSpec = {
  lot: "001", plate: "ABC1D23", result: "Vendido", saleAmount: "1.234,56",
  auctionDate: "01/12/2026", bidderName: "Comprador Exemplo", bidderDocument: "52998224725",
};
const DATE_STYLE = 1;
const TIME_STYLE = 2;
const ELAPSED_STYLE = 3;
const CURRENCY_STYLE = 4;
const STYLES = `<styleSheet><numFmts count="3"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="165" formatCode="[h]"/><numFmt numFmtId="166" formatCode="_-&quot;R$ dmy&quot;* #,##0.00_-;[Red]\\-[$R$-416]#,##0.00"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="20"/><xf numFmtId="165"/><xf numFmtId="166"></xf></cellXfs></styleSheet>`;

function cellXml(reference: string, spec: CellSpec): string {
  if (typeof spec === "string") return `<c r="${reference}" t="inlineStr"><is><t>${xml(spec)}</t></is></c>`;
  const attributes = `r="${reference}"${spec.s === undefined ? "" : ` s="${spec.s}"`}${spec.t === undefined ? "" : ` t="${spec.t}"`}`;
  return `<c ${attributes}>${spec.inner ?? `<v>${xml(spec.v ?? "")}</v>`}</c>`;
}

function rowXml(line: number, spec: RowSpec): string {
  const cells = RESULT_COLUMNS.flatMap((column, index) => {
    const value = spec[column.key];
    return value === undefined ? [] : [cellXml(`${String.fromCharCode(65 + index)}${line}`, value)];
  });
  return `<row r="${line}">${cells.join("")}</row>`;
}

const headerRow = rowXml(1, Object.fromEntries(RESULT_COLUMNS.map((column) => [column.key, column.title])));
const worksheet = (rows: string): string => `<worksheet><sheetData>${rows}</sheetData></worksheet>`;

function resultBook(rows: string, extra: Record<string, string> = {}): Buffer {
  return minimalXlsx(worksheet(headerRow + rows), { "xl/styles.xml": STYLES, ...extra });
}

function one(overrides: RowSpec, extra?: Record<string, string>) {
  const rows = parse(resultBook(rowXml(2, { ...SOLD_ROW, ...overrides }), extra));
  assert.equal(rows.length, 1);
  return rows[0]!;
}

function refuses(run: () => unknown, code: string, where: { line?: number; column?: string; says?: RegExp } = {}, label?: string): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof XlsxResultError, `${label ?? code}: erro cru ${String(error)}`);
    assert.equal(error.code, code, label);
    if (where.line !== undefined) assert.equal(error.line, where.line, label);
    if (where.column !== undefined) assert.equal(error.column, where.column, label);
    if (where.says) assert.match(error.message, where.says, label);
    return true;
  }, label);
}

function deflatedXlsx(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const single = oneDeflatedFile(name, text);
    const centralOffset = single.readUInt32LE(single.length - 6);
    const central = Buffer.from(single.subarray(centralOffset, single.length - 22));
    central.writeUInt32LE(offset, 42);
    locals.push(single.subarray(0, centralOffset));
    centrals.push(central);
    offset += centralOffset;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8); end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const WORKBOOK = `<workbook xmlns:r="r"><sheets><sheet name="Resultado" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const RELATIONS = `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;

function compressedBook(sheet: string, extra: Record<string, string> = {}): Buffer {
  return deflatedXlsx({ "xl/workbook.xml": WORKBOOK, "xl/_rels/workbook.xml.rels": RELATIONS, "xl/worksheets/sheet1.xml": sheet, ...extra });
}

const CHILD = `
import { readFileSync } from "node:fs";
const { readXlsx, parseResultSheet } = await import(process.argv[1]);
let out;
try { out = { rows: parseResultSheet(readXlsx(readFileSync(0))).length }; }
catch (error) { out = { name: error.name, code: error.code, line: error.line, column: error.column, message: error.message }; }
console.log(JSON.stringify(out));`;

/** Lê em outro processo: com 256 MB de memória: travar ou cair vira teste vermelho em vez de derrubar a suíte. */
function readInChild(book: Buffer): { rows?: number; name?: string; code?: string; line?: number; column?: string; message?: string } {
  assert.ok(book.length <= 1024 * 1024, "o arquivo hostil tem de caber no limite de envio");
  const module = new URL("../src/modules/auction/auction-result-xlsx.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--max-old-space-size=256", "--import", "tsx", "--input-type=module", "-e", CHILD, module], { input: book, timeout: 30_000, encoding: "utf8" });
  assert.equal(child.signal, null, "a leitura não terminou em 30 s ou o processo caiu");
  assert.equal(child.status, 0, `o processo caiu: ${child.stderr.slice(-300)}`);
  return JSON.parse(child.stdout) as ReturnType<typeof readInChild>;
}

const MEGABYTES_19 = 19 * 1024 * 1024;
const fill = (piece: string): string => piece.repeat(Math.floor(MEGABYTES_19 / piece.length));
const goodRows = headerRow + rowXml(2, SOLD_ROW);

const UNCLOSED: readonly [string, () => Buffer, { line?: number; says: RegExp }][] = [
  ["19 MB de <row> sem fechamento", () => compressedBook(worksheet(goodRows + fill("<row>"))), { line: 3, says: /<row> sem fechamento na linha 3/ }],
  ["19 MB de <c> sem fechamento", () => compressedBook(worksheet(`${goodRows}<row r="7">${fill('<c r="A7">')}`)), { line: 7, says: /<c> sem fechamento na linha 7/ }],
  ["19 MB de <v> sem fechamento", () => compressedBook(worksheet(`${goodRows}<row r="8"><c r="A8">${fill("<v>")}`)), { line: 8, says: /<v> sem fechamento na linha 8/ }],
  ["19 MB de <si> sem fechamento", () => compressedBook(worksheet(goodRows), { "xl/sharedStrings.xml": `<sst>${fill("<si>")}</sst>` }), { says: /<si> sem fechamento na linha 1 de xl\/sharedStrings\.xml/ }],
  ["19 MB de <t> sem fechamento", () => compressedBook(worksheet(goodRows), { "xl/sharedStrings.xml": `<sst><si>${fill("<t>")}</sst>` }), { says: /<t> sem fechamento na linha 1 de xl\/sharedStrings\.xml/ }],
  ["etiqueta com nome de atributo de 19 MB", () => compressedBook(worksheet(`${goodRows}<row r="9" ${fill("a")}`)), { line: 2, says: /<row> sem fechamento/ }],
];
for (const [label, build, expected] of UNCLOSED) {
  test(`T-E12 nao trava: ${label}`, () => {
    const answer = readInChild(build());
    assert.equal(answer.code, "XLSX_MALFORMED_XML");
    assert.equal(answer.line, expected.line);
    assert.match(answer.message ?? "", expected.says);
  });
}

for (const [label, saleAmount] of [
  ["1E300000000 em celula numerica", { v: "1E300000000" }],
  ["1E300000000 em texto", "1E300000000"],
  ["1E1000000000 em celula numerica", { v: "1E1000000000" }],
  ["1E-100000000 em celula numerica", { v: "1E-100000000" }],
  ["18 milhoes de algarismos em texto", "9".repeat(18_000_000)],
] satisfies [string, CellSpec][]) {
  test(`T-E12 nao trava: valor ${label}`, () => {
    const answer = readInChild(compressedBook(worksheet(headerRow + rowXml(2, { ...SOLD_ROW, saleAmount }))));
    assert.equal(answer.name, "XlsxResultError", "nunca RangeError cru");
    assert.equal(answer.line, 2);
    assert.equal(answer.column, "G");
  });
}

test("T-E12 nao trava: texto de 8 MB citado por 5.000 celulas", () => {
  const cells = Array.from({ length: 5000 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}" t="s"><v>0</v></c></row>`).join("");
  assert.equal(readInChild(compressedBook(worksheet(cells), { "xl/sharedStrings.xml": `<sst><si><t>${"a".repeat(8_000_000)}</t></si></sst>` })).code, "XLSX_TEXT_TOO_LONG");
});

test("T-E12 estrutura quebrada e recusada, nunca adivinhada", () => {
  const bad = (rows: string, code: string, line?: number): void => refuses(() => parse(minimalXlsx(rows)), code, { line }, rows.slice(-60));
  bad(`<worksheet><sheetData>${goodRows}`, "XLSX_MALFORMED_XML", 2);
  bad(`<worksheet><sheetData>${headerRow}<row r="4"><c r="A4"><v>1</v></row></sheetData></worksheet>`, "XLSX_MALFORMED_XML", 4);
  bad(`${worksheet(goodRows)}<worksheet/>`, "XLSX_MALFORMED_XML");
  bad(`<worksheet><sheetData>${goodRows}<!-- aberto`, "XLSX_MALFORMED_XML");
  bad(worksheet(`${goodRows}${rowXml(2, SOLD_ROW)}`), "XLSX_CORRUPT");
  bad(worksheet(`${headerRow}<row r="3"><c r="A3" t="inlineStr"><is><t>1</t></is></c><c r="A3" t="inlineStr"><is><t>2</t></is></c></row>`), "XLSX_CORRUPT");
  bad(worksheet(`${headerRow}<row r="3"><c r="A4"><v>1</v></c></row>`), "XLSX_CORRUPT");
  bad(worksheet(`${headerRow}<Row r="2"></Row>`), "XLSX_UNSUPPORTED_STRUCTURE");
  bad(worksheet(`${headerRow}<row r="2"><c r="A2" t="s"><v></v></c></row>`), "XLSX_CORRUPT");
});

test("T-E12 limites de linhas, colunas, celulas e textos", () => {
  const book = resultBook(rowXml(2, SOLD_ROW), { "xl/sharedStrings.xml": "<sst><si><t>abc</t></si><si/><si/></sst>" });
  assert.equal(parse(book, { maxRows: 1, maxColumns: 14, maxCells: 21, maxSharedStrings: 3 }).length, 1);
  refuses(() => readXlsx(resultBook(rowXml(2, SOLD_ROW) + rowXml(3, SOLD_ROW)), { maxRows: 1 }), "XLSX_TOO_MANY_ROWS", { line: 3 });
  refuses(() => readXlsx(book, { maxColumns: 13 }), "XLSX_TOO_MANY_COLUMNS", { line: 1, column: "N" });
  refuses(() => readXlsx(book, { maxCells: 20 }), "XLSX_TOO_MANY_CELLS", { line: 2 });
  refuses(() => readXlsx(book, { maxSharedStrings: 2 }), "XLSX_TOO_MANY_TEXTS");
  refuses(() => one({ observation: "a".repeat(32_768) }), "XLSX_TEXT_TOO_LONG", { line: 2, column: "N" });
  assert.equal(one({ observation: "a".repeat(32_767) }).observation.length, 32_767);
  const amplified = compressedBook(
    worksheet(Array.from({ length: 1000 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}" t="s"><v>0</v></c></row>`).join("")),
    { "xl/sharedStrings.xml": `<sst><si><t>${"a".repeat(32_000)}</t></si></sst>` },
  );
  refuses(() => readXlsx(amplified), "XLSX_TOO_LARGE");
});

test("T-E11 dinheiro: o que nao e um numero so e recusado, dizendo linha, coluna e o que veio", () => {
  const cases: [string, CellSpec, RegExp][] = [
    ["data 01/12/2026", { v: "46357", s: DATE_STYLE }, /uma data/],
    ["data em texto", "01/12/2026", /uma data/],
    ["data ISO", { t: "d", v: "2026-12-01" }, /uma data/],
    ["hora", { v: "0.5", s: TIME_STYLE }, /uma hora/],
    ["horas corridas", { v: "1.5", s: ELAPSED_STYLE }, /uma hora/],
    ["VERDADEIRO", { t: "b", v: "1" }, /VERDADEIRO ou FALSO/],
    ["FALSO", { t: "b", v: "0" }, /VERDADEIRO ou FALSO/],
    ["dois numeros", "10 20", /mais de um número/],
    ["dois numeros que parecem milhar", "10 200", /mais de um número/],
    ["dois espacos", "1  234,56", /mais de um número/],
    ["quebra no meio", "5000\n6000", /quebra de linha/],
    ["quebra que imita milhar", "5\n000,00", /quebra de linha/],
    ["expoente em texto", "1e3", /não é um valor em reais/],
    ["formato americano", "1,234.56", /não é um valor em reais/],
    ["ponto que pode ser milhar", "1.234", /não é um valor em reais/],
    ["acima do limite em texto", "1000000000000,00", /não é um valor em reais/],
    ["tres casas", { v: "1234.565" }, /mais de duas casas/],
    ["quatro casas", { v: "1234.5649" }, /mais de duas casas/],
    ["acima do limite", { v: "1E12" }, /fora do limite/],
  ];
  for (const [label, saleAmount, says] of cases) {
    const row = { ...SOLD_ROW, saleAmount };
    refuses(() => parse(resultBook(rowXml(2, SOLD_ROW) + rowXml(5, row))), "INVALID_MONEY", { line: 5, column: "G", says }, label);
    refuses(() => one({ saleAmount, result: "Não pago" }), "INVALID_MONEY", { line: 2, column: "G" }, `${label}, não pago`);
  }
  for (const [raw, shown] of [["#N/A", "#N/D"], ["#REF!", "#REF!"]] as const) {
    refuses(() => one({ saleAmount: { t: "e", v: raw } }), "CELL_ERROR", { line: 2, column: "G", says: new RegExp(shown) });
  }
});

test("T-E11 dinheiro: formas validas continuam lidas", () => {
  const cases: [CellSpec, bigint][] = [
    ["1.234,56", 123_456n], ["1.234.567,8", 123_456_780n], ["1234,5", 123_450n], ["1234.56", 123_456n], ["12.50", 1250n], ["5000", 500_000n],
    [" 1.234,56\n", 123_456n], ["1 234,56", 123_456n], ["1\u00a0234\u00a0567,89", 123_456_789n], ["999999999999,99", 99_999_999_999_999n],
    [{ v: "1234.56", s: CURRENCY_STYLE }, 123_456n], [{ v: "1.23456E3" }, 123_456n], [{ v: "1E3" }, 100_000n], [{ v: "0.30000000000000004" }, 30n],
    [{ inner: "<f>1000*1.05</f><v>1050</v>" }, 105_000n],
  ];
  for (const [saleAmount, cents] of cases) assert.equal(one({ saleAmount }).saleAmountCents, cents, JSON.stringify(saleAmount));
});

test("T-E11 dinheiro: centavos certos em valor alto entram e a terceira casa de verdade nao", () => {
  assert.equal(one({ saleAmount: { v: "611073.56999999995" } }).saleAmountCents, 61_107_357n, "o Excel grava 611073,57 assim");
  const amounts = Array.from({ length: 4000 }, (_, index) => {
    const top = 10 ** (3 + (index % 12));
    return Math.floor(top * (1 + ((index * 7919) % 9000) / 1000)) + (index % 100);
  }).filter((cents) => cents < 1e14);
  const sheet = amounts.map((cents, index) => rowXml(index + 2, { ...SOLD_ROW, saleAmount: { v: (cents / 100).toPrecision(17) } })).join("");
  const rows = parse(compressedBook(worksheet(headerRow + sheet)));
  assert.ok(amounts.length > 3500);
  assert.deepEqual(rows.map((row) => row.saleAmountCents), amounts.map(BigInt), "17 algarismos, de R$ 10 a quase R$ 1 trilhão");
  for (const raw of ["611073.571", "611073.5701", "9999999.991", "999999999.999", "123456789012.341", "999999999999.991", "0.001", "10.0000001"]) {
    refuses(() => one({ saleAmount: { v: raw } }), "INVALID_MONEY", { line: 2, column: "G" }, raw);
  }
});

test("T-E11 a linha do erro e a da planilha, mesmo com linhas vazias autofechadas", () => {
  const blanks = `<row r="3" ht="30" customHeight="1"/><row r="4" ht="31"/>`;
  refuses(() => parse(resultBook(`${rowXml(2, SOLD_ROW)}${blanks}${rowXml(5, { ...SOLD_ROW, saleAmount: { v: "20.123" } })}`)), "INVALID_MONEY", { line: 5, column: "G", says: /linha 5/ });
  const rows = parse(resultBook(`${rowXml(2, SOLD_ROW)}${blanks}${rowXml(6, { ...SOLD_ROW, lot: "002" })}`));
  assert.deepEqual(rows.map((row) => [row.sourceLine, row.lot]), [[2, "001"], [6, "002"]]);
});

test("T-E11 texto partilhado vazio ocupa a sua posicao", () => {
  const shared = { "xl/sharedStrings.xml": "<sst><si/><si><t>Compradora Um</t></si><si><t>Comprador Dois</t></si><si><r><t/></r><r><t>Fula</t></r><r><t>no</t></r><rPh><t>leitura</t></rPh></si></sst>" };
  assert.equal(one({ bidderName: { t: "s", v: "1" } }, shared).bidderName, "Compradora Um");
  assert.equal(one({ bidderName: { t: "s", v: "2" } }, shared).bidderName, "Comprador Dois");
  assert.equal(one({ bidderName: { t: "s", v: "3" } }, shared).bidderName, "Fulano", "etiqueta vazia nao suja o nome");
  assert.equal(one({ observation: { t: "s", v: "0" } }, shared).observation, "");
  refuses(() => one({ bidderName: { t: "s", v: "4" } }, shared), "XLSX_CORRUPT");
});

test("T-E11 erro do Excel e recusado em qualquer coluna do modelo", () => {
  RESULT_COLUMNS.forEach((column, index) => {
    refuses(() => one({ [column.key]: { t: "e", v: "#N/A" } }), "CELL_ERROR", { line: 2, column: String.fromCharCode(65 + index), says: /#N\/D/ }, column.title);
  });
  refuses(() => one({ bidderName: { t: "b", v: "1" } }), "BIDDER_INVALID", { line: 2, column: "I" });
  refuses(() => one({ result: "Não pago", saleAmount: { inner: "<f>1+1</f><v></v>" } }), "FORMULA_WITHOUT_RESULT", { line: 2, column: "G" });
  assert.equal(one({ observation: { t: "str", inner: "<f>\"\"</f><v></v>" } }).observation, "", "formula de texto pode dar vazio");
});

test("T-E11 titulo repetido e recusado com a coluna repetida", () => {
  const twice = headerRow.replace("</row>", `${cellXml("P1", "Valor venda")}</row>`);
  refuses(() => parse(minimalXlsx(worksheet(twice + rowXml(2, SOLD_ROW)))), "RESULT_COLUMN_REPEATED", { line: 1, column: "P", says: /título repetido/ });
});

test("T-E11 aba: vale a primeira visivel com os titulos; a oculta nunca e lida", () => {
  const workbook = (first: string): string => `<workbook xmlns:r="r"><sheets><sheet name="Um" sheetId="1" ${first} r:id="rId1"/><sheet name="Dois" sheetId="2" r:id="rId2"/></sheets></workbook>`;
  const extra = (first: string): Record<string, string> => ({
    "xl/workbook.xml": workbook(first),
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
    "xl/worksheets/sheet2.xml": worksheet(headerRow + rowXml(2, { ...SOLD_ROW, lot: "777" })),
  });
  assert.deepEqual(parse(resultBook(rowXml(2, SOLD_ROW), extra(""))).map((row) => row.lot), ["001"], "o plano manda ler a primeira");
  for (const state of ["hidden", "veryHidden"]) {
    assert.deepEqual(parse(resultBook(rowXml(2, SOLD_ROW), extra(`state="${state}"`))).map((row) => row.lot), ["777"]);
  }
  const onlyHidden = WORKBOOK.replace("r:id", 'state="hidden" r:id');
  refuses(() => parse(resultBook(rowXml(2, SOLD_ROW), { "xl/workbook.xml": onlyHidden })), "XLSX_NO_VISIBLE_SHEET");
});

test("T-E11 linha que nao se entende para a leitura, nunca some nem passa", () => {
  refuses(() => parse(resultBook(rowXml(2, { ...SOLD_ROW, result: "Condicional" }) + rowXml(3, SOLD_ROW))), "RESULT_INVALID", { line: 2, column: "F" });
  refuses(() => one({ saleAmount: "" }), "MONEY_REQUIRED", { line: 2, column: "G" });
  refuses(() => one({ bidderDocument: "529.982.247-24" }), "DOCUMENT_INVALID", { line: 2, column: "J" });
  refuses(() => one({ bidderDocument: "11.222.333/0001-80" }), "DOCUMENT_INVALID", { line: 2, column: "J" });
  assert.equal(one({ bidderDocument: "11.222.333/0001-81" }).bidderDocument, "11222333000181");
});

test("T-E12 zip adulterado: nome que sai da pasta, conteudo trocado e entradas sobrepostas", () => {
  for (const name of ["../fora.xml", "xl/../../fora.xml", "xl\\..\\..\\fora.xml", "/fora.xml", "C:/fora.xml"]) {
    refuses(() => readXlsx(resultBook(rowXml(2, SOLD_ROW), { [name]: "<a/>" })), "XLSX_CORRUPT", {}, name);
  }
  const tampered = resultBook(rowXml(2, SOLD_ROW));
  tampered[tampered.indexOf("1.234,56")] = "9".charCodeAt(0);
  refuses(() => readXlsx(tampered), "XLSX_CORRUPT", {}, "valor trocado depois de gravado");

  // O mesmo trecho citado muitas vezes no indice: caberia no limite descompactado e custaria muito mais que o arquivo.
  const noise = Array.from({ length: 1500 }, (_, index) => ((index * 2_654_435_761) >>> 0).toString(36)).join("");
  const book = compressedBook(worksheet(goodRows), { "xl/a0.bin": noise });
  assert.equal(readXlsx(book).rows.length, 2);
  const directory = book.readUInt32LE(book.length - 6);
  const entryStart = book.indexOf("xl/a0.bin", directory) - 46;
  const entry = book.subarray(entryStart, entryStart + 46 + 9);
  const copies = Array.from({ length: 9 }, (_, index) => {
    const copy = Buffer.from(entry);
    copy.write(String(index + 1), 46 + 4);
    return copy;
  });
  const end = Buffer.from(book.subarray(book.length - 22));
  end.writeUInt16LE(end.readUInt16LE(8) + 9, 8); end.writeUInt16LE(end.readUInt16LE(10) + 9, 10);
  end.writeUInt32LE(end.readUInt32LE(12) + 9 * entry.length, 12);
  refuses(() => readXlsx(Buffer.concat([book.subarray(0, book.length - 22), ...copies, end])), "XLSX_CORRUPT", {}, "entradas sobrepostas");
});

test("T-E11 planilha com prefixo de namespace e lida igual", () => {
  const prefixed = worksheet(headerRow + rowXml(2, SOLD_ROW)).replace(/<(\/?)(\w)/g, "<$1x:$2");
  assert.equal(parse(minimalXlsx(prefixed))[0]?.saleAmountCents, 123_456n);
});

const entityCell = (text: string): string => `<row r="3"><c r="A3" t="inlineStr"><is><t>${text}</t></is></c></row>`;
const MEMORY: readonly [string, () => Buffer, string][] = [
  ["5 milhoes de &#1; numa celula", () => compressedBook(worksheet(goodRows + entityCell(fill("&#1;")))), "XLSX_TEXT_TOO_LONG"],
  ["5 milhoes de &lt; numa celula", () => compressedBook(worksheet(goodRows + entityCell(fill("&lt;")))), "XLSX_TEXT_TOO_LONG"],
  ["5 milhoes de &#1; num atributo", () => compressedBook(worksheet(`${goodRows}<row r="3" x="${fill("&#1;")}"/>`)), "XLSX_MALFORMED_XML"],
  ["5 milhoes de &#1; num texto partilhado", () => compressedBook(worksheet(goodRows), { "xl/sharedStrings.xml": `<sst><si><t>${fill("&#1;")}</t></si></sst>` }), "XLSX_TEXT_TOO_LONG"],
  ["19 MB num formato de numero", () => compressedBook(worksheet(goodRows), { "xl/styles.xml": `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="${fill("[")}"/></numFmts></styleSheet>` }), "XLSX_MALFORMED_XML"],
  ["entidades espalhadas por muitas celulas", () => compressedBook(worksheet(goodRows + Array.from({ length: 300 }, (_, index) => entityCell("&#49;".repeat(1000)).replaceAll("3\"", `${index + 3}"`)).join(""))), "XLSX_TOO_COMPLEX"],
  ["milhoes de comentarios", () => compressedBook(worksheet(goodRows + fill("<!---->"))), "XLSX_TOO_COMPLEX"],
  ["milhoes de atributos", () => compressedBook(`<worksheet><sheetData>${goodRows}</sheetData>${'<a b="1" c="2" d="3"/>'.repeat(400_000)}</worksheet>`), "XLSX_TOO_COMPLEX"],
  ["milhares de abas", () => compressedBook(worksheet(goodRows), { "xl/workbook.xml": WORKBOOK.replace("<sheets>", `<sheets>${'<sheet name="a" r:id="rId1"/>'.repeat(600_000)}`) }), "XLSX_TOO_COMPLEX"],
  ["milhares de relacoes", () => compressedBook(worksheet(goodRows), { "xl/_rels/workbook.xml.rels": `<Relationships>${Array.from({ length: 100_000 }, (_, index) => `<Relationship Id="a${index}" Target="x.xml"/>`).join("")}</Relationships>` }), "XLSX_TOO_COMPLEX"],
  ["milhares de formatos", () => compressedBook(worksheet(goodRows), { "xl/styles.xml": `<styleSheet><cellXfs>${"<xf/>".repeat(70_000)}</cellXfs></styleSheet>` }), "XLSX_TOO_COMPLEX"],
];
for (const [label, build, code] of MEMORY) {
  test(`T-E12 nao cai com 256 MB: ${label}`, () => {
    const answer = readInChild(build());
    assert.equal(answer.name, "XlsxResultError");
    assert.equal(answer.code, code);
  });
}

test("T-E12 nao cai com 256 MB: planilha honesta de 5.000 veiculos e lida inteira", () => {
  const texts: string[] = [];
  const full: RowSpec = { ...SOLD_ROW, chassis: "9BWZZZ377VT004251", renavam: "12345678901", vehicle: "Sedan & Cia", invoiceNumber: "NF-9", noticeNumber: "ED-9", noticeDate: "02/12/2026", observation: "ok" };
  const sheet = (count: number): string => headerRow + Array.from({ length: count }, (_, index) => rowXml(index + 2, Object.fromEntries(
    Object.entries(full).map(([key, value]) => [key, { t: "s", v: String(texts.push(key === "bidderName" || key === "vehicle" ? `${String(value)} ${index}` : String(value)) - 1) }]),
  ))).join("");
  const book = (count: number): Buffer => {
    texts.length = 0;
    const rows = sheet(count);
    return compressedBook(worksheet(rows), { "xl/sharedStrings.xml": `<sst>${texts.map((text) => `<si><t>${xml(text)}</t></si>`).join("")}</sst>` });
  };
  assert.equal(readInChild(book(5000)).rows, 5000);
  const over = readInChild(book(5001));
  assert.equal(over.code, "XLSX_TOO_MANY_ROWS");
  assert.equal(over.line, 5002);
});

test("T-E12 orcamento de etiquetas, atributos e entidades e do arquivo inteiro", () => {
  const book = resultBook(rowXml(2, { ...SOLD_ROW, vehicle: "a & b" }), { "xl/sharedStrings.xml": "<sst><si><t>&lt;&gt;</t></si></sst>" });
  assert.equal(parse(book, { maxEntities: 5 }).length, 1, "2 no formato de moeda contam junto");
  refuses(() => readXlsx(book, { maxEntities: 4 }), "XLSX_TOO_COMPLEX");
  refuses(() => readXlsx(book, { maxMarks: 60 }), "XLSX_TOO_COMPLEX");
  refuses(() => readXlsx(book, { maxAttributes: 40 }), "XLSX_TOO_COMPLEX", { says: /Copie só as linhas/ });
  assert.equal(one({ vehicle: { t: "inlineStr", inner: "<is><t>&#65;&#x42;&amp;&nada;&</t></is>" } }).vehicle, "AB&&nada;&");
});

test("T-E11 dinheiro com R$ em texto: so o formato inequivoco", () => {
  for (const [text, cents] of [["R$ 1.234,56", 123_456n], ["R$1.234.567,89", 123_456_789n], ["R$ 500,00", 50_000n], ["r$\u00a0 12,30", 1230n], ["-R$ 10,00", -1000n], ["R$ -10,00", -1000n]] as const) {
    assert.equal(one({ saleAmount: text }).saleAmountCents, cents, text);
  }
  for (const text of ["1.234", "R$ 1.234", "R$ 1234", "R$ 1234.56", "R$ 1,234.56", "R$ 10 20", "R$ 10,00 R$ 20,00", "-R$ -10,00", "US$ 1.234,56", "R$", "R$ 1.23,45"]) {
    refuses(() => one({ saleAmount: text }), "INVALID_MONEY", { line: 2, column: "G", says: /; escreva 1234,56\.$/ }, text);
  }
  refuses(() => one({ auctionDate: "1/2/2026" }), "DATE_INVALID", { line: 2, column: "H", says: /; escreva dd\/mm\/aaaa\.$/ });
  refuses(() => one({ auctionDate: { v: "-5", s: DATE_STYLE } }), "DATE_INVALID", { line: 2, column: "H", says: /; escreva dd\/mm\/aaaa\.$/ });
});

test("T-E11 sinal de menos nunca se perde", () => {
  assert.equal(one({ saleAmount: "-1.234,56" }).saleAmountCents, -123_456n);
  assert.equal(one({ saleAmount: { v: "-1234.56" } }).saleAmountCents, -123_456n);
});

test("T-E12 celula ou linha em outro vocabulario e recusada, nunca some", () => {
  const good = rowXml(2, SOLD_ROW);
  const dateCell = cellXml("H2", "01/12/2026");
  assert.ok(good.includes(dateCell));
  const shapes: [string, string, number | undefined][] = [
    ["celula com outro prefixo", worksheet(headerRow + good.replace(dateCell, dateCell.replace("<c ", "<x:c ").replace("</c>", "</x:c>"))), 2],
    ["celula em AlternateContent", worksheet(headerRow + good.replace(dateCell, `<mc:AlternateContent><mc:Choice>${dateCell}</mc:Choice></mc:AlternateContent>`)), 2],
    ["linha com outro prefixo", worksheet(headerRow + good.replace("<row", "<x:row").replace("</row", "</x:row")), 1],
    ["linha em AlternateContent", worksheet(`${headerRow}<mc:AlternateContent>${good}</mc:AlternateContent>`), 1],
    ["sheetData com outro prefixo", `${worksheet(goodRows).replace("</worksheet>", "")}<x:sheetData>${rowXml(3, SOLD_ROW)}</x:sheetData></worksheet>`, 2],
    ["sheetData em AlternateContent", `${worksheet(goodRows).replace("</worksheet>", "")}<mc:AlternateContent><sheetData>${rowXml(3, SOLD_ROW)}</sheetData></mc:AlternateContent></worksheet>`, 2],
    ["valor com outro prefixo", worksheet(headerRow + rowXml(2, { ...SOLD_ROW, saleAmount: { inner: "<x:v>55</x:v>" } })), 2],
    ["texto com outro prefixo", worksheet(headerRow + rowXml(2, { ...SOLD_ROW, bidderName: { t: "inlineStr", inner: "<is><t>Ana</t><x:t> Lima</x:t></is>" } })), 2],
  ];
  for (const [label, sheet, line] of shapes) {
    refuses(() => parse(minimalXlsx(sheet)), "XLSX_UNSUPPORTED_STRUCTURE", { line, says: /salve de novo como \.xlsx/ }, label);
  }
  refuses(() => one({}, { "xl/sharedStrings.xml": "<sst><x:si><t>a</t></x:si></sst>" }), "XLSX_UNSUPPORTED_STRUCTURE");
  refuses(() => one({}, { "xl/workbook.xml": WORKBOOK.replace("<sheets>", '<sheets><x:sheet name="a" r:id="rId9"/>') }), "XLSX_UNSUPPORTED_STRUCTURE");
  refuses(() => one({}, { "xl/styles.xml": STYLES.replace("<cellXfs count=\"5\">", "<cellXfs count=\"5\"><x:xf/>") }), "XLSX_UNSUPPORTED_STRUCTURE");
  const harmless = `${worksheet(headerRow + good.replace("</row>", "<extLst><ext><x:q/></ext></extLst></row>")).replace("</worksheet>", "")}<mc:AlternateContent><mc:Choice><controls><anchor><xdr:row>3</xdr:row></anchor></controls></mc:Choice></mc:AlternateContent><extLst><ext><x14:v>1</x14:v></ext></extLst></worksheet>`;
  assert.equal(parse(minimalXlsx(harmless)).length, 1, "controles e extensoes fora das celulas nao atrapalham");
});

test("T-E12 comentario, CDATA, aba sem arquivo e estilo inexistente", () => {
  assert.equal(one({ saleAmount: { inner: "<v>12<!-- <v>9</v> -->34</v>" } }).saleAmountCents, 123_400n);
  assert.equal(parse(resultBook(`${rowXml(2, SOLD_ROW)}<!-- ${rowXml(3, SOLD_ROW)} -->`)).length, 1);
  assert.equal(one({ saleAmount: { inner: "<v><![CDATA[1234.5]]></v>" } }).saleAmountCents, 123_450n);
  assert.equal(one({ bidderName: { t: "inlineStr", inner: "<is><t><![CDATA[Zé &amp; <Cia>]]></t></is>" } }).bidderName, "Zé &amp; <Cia>");
  refuses(() => one({}, { "xl/workbook.xml": WORKBOOK.replace("<sheets>", '<sheets><sheet name="Perdida" sheetId="9" r:id="rId9"/>') }), "XLSX_CORRUPT");
  refuses(() => one({ saleAmount: { v: "5", s: 99 } }), "XLSX_CORRUPT");
});
