import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAuctionPickupExport } from "../src/modules/auction/auction-pickup-report.export.js";
import type { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";

type Row = Awaited<ReturnType<AuctionPickupReportService["list"]>>["items"][number];

const headers = [
  "Lote", "Lacre", "Placa", "Fabricante", "Modelo", "Cor", "Pátio", "Filial",
  "Entrada", "Saída", "Tipo do DF-e", "Número do DF-e", "Data do DF-e",
  "Situação do DF-e", "Transporte", "Valor do arremate", "Moeda",
];

function row(index: number, soldAmount: string | null): Row {
  return {
    id: `pickup-${index}`, source: "current", process_id: `process-${index}`,
    auction_event_id: "event", lot_number: "002", seal: String(index),
    plate: "TST0A00", vehicle_brand: "Fabricante", vehicle_model: "Modelo",
    vehicle_color: "Cor", yard_id: "yard", yard_name: "Pátio",
    branch_id: "branch", branch_name: "Filial",
    entered_at: null, released_at: "2026-01-02T00:00:00.000Z",
    dfe: { type: "NF-e", number: "0007", issued_at: null, status: "emitido" },
    transport: { modality: "Próprio" }, sold_amount: soldAmount, currency: "BRL",
  };
}

function csvRows(projection: Parameters<typeof buildAuctionPickupExport>[1]): string[][] {
  return buildAuctionPickupExport("csv", projection).body.toString("utf8")
    .replace(/^\ufeff/, "").split("\r\n").map((line) => line.split(";"));
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      const lowBit = crc & 1;
      crc >>>= 1;
      if (lowBit) crc ^= 0xedb88320;
    }
  }
  return (~crc) >>> 0;
}

function worksheetRows(body: Buffer): string[][] {
  const end = body.length - 22;
  assert.equal(body.readUInt32LE(end), 0x06054b50);
  const directory = body.readUInt32LE(end + 16);
  let offset = directory;
  let worksheet: string | undefined;
  for (let i = 0; i < body.readUInt16LE(end + 10); i++) {
    assert.equal(body.readUInt32LE(offset), 0x02014b50);
    const nameLength = body.readUInt16LE(offset + 28);
    const name = body.toString("utf8", offset + 46, offset + 46 + nameLength);
    const local = body.readUInt32LE(offset + 42);
    assert.equal(body.readUInt32LE(local), 0x04034b50);
    assert.equal(body.readUInt16LE(local + 8), 0);
    const start = local + 30 + body.readUInt16LE(local + 26) + body.readUInt16LE(local + 28);
    const data = body.subarray(start, start + body.readUInt32LE(offset + 20));
    assert.equal(body.readUInt32LE(offset + 16), crc32(data), name);
    assert.equal(body.readUInt32LE(local + 14), crc32(data), name);
    if (name === "xl/worksheets/sheet1.xml") worksheet = data.toString("utf8");
    offset += 46 + nameLength + body.readUInt16LE(offset + 30) + body.readUInt16LE(offset + 32);
  }
  assert.equal(offset, end);
  assert.ok(worksheet);
  assert.doesNotMatch(worksheet, /<f[\s>]/);
  return Array.from(worksheet.matchAll(/<row r="\d+">(.*?)<\/row>/g), ([, cells]) =>
    Array.from(cells!.matchAll(/<c r="[A-Z]+\d+" t="inlineStr"><is><t>(.*?)<\/t><\/is><\/c>/g), ([, value]) => value!),
  );
}

function total(value: string): string[] {
  return headers.map((_, index) => index === 0 ? "TOTAL" : index === 15 ? value : "");
}

test("T-A07-TABELA exporta todas as linhas, preserva empates e soma centavos exatos", () => {
  const items = Array.from({ length: 205 }, (_, index) =>
    row(205 - index, index === 0 ? "90071992547409.91" : "0.01"),
  );
  const expected = [headers, ...items.map((item, index) => [
    "002", String(205 - index), "TST0A00", "Fabricante", "Modelo", "Cor",
    "Pátio", "Filial", "", "2026-01-02T00:00:00.000Z", "NF-e", "0007", "",
    "emitido", "Próprio", item.sold_amount!, "BRL",
  ]), total("90071992547411.95")];
  const projection = { items, money_restricted: false };
  assert.deepEqual(csvRows(projection), expected);
  const xlsx = buildAuctionPickupExport("xlsx", projection);
  assert.equal(xlsx.rowCount, 205);
  assert.deepEqual(worksheetRows(xlsx.body), expected);
});

test("T-A07-TABELA mantém restritos em branco e soma somente valores presentes", () => {
  for (const [items, moneyRestricted, expectedTotal] of [
    [[row(1, null)], true, ""],
    [[row(2, "0.03"), row(1, null)], false, "0.03"],
    [[], false, "0.00"],
    [[], true, ""],
  ] as const) {
    const projection = { items, money_restricted: moneyRestricted };
    const csv = csvRows(projection);
    const xlsx = worksheetRows(buildAuctionPickupExport("xlsx", projection).body);
    assert.deepEqual(csv, xlsx);
    assert.deepEqual(csv.map((line) => line[15]), [
      "Valor do arremate", ...items.map((item) => item.sold_amount ?? ""), expectedTotal,
    ]);
  }
});

test("T-A08 neutraliza os quatro prefixos no CSV e valida texto e CRC no XLSX", () => {
  const texts = ["=1+1", "+texto", "-texto", "@texto"];
  const projection = {
    items: texts.map((text, index) => ({ ...row(index, null), lot_number: text })),
    money_restricted: true,
  };
  const protectedTexts = texts.map((text) => `'${text}`);
  const actualCsv = csvRows(projection).slice(1, -1).map((line) => line[0]);
  assert.deepEqual(actualCsv, protectedTexts);
  const actualXlsx = worksheetRows(buildAuctionPickupExport("xlsx", projection).body)
    .slice(1, -1).map((line) => line[0]);
  assert.deepEqual(actualXlsx, protectedTexts);
});
