import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { RESULT_COLUMNS } from "../src/modules/auction/auction-result-columns.js";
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
