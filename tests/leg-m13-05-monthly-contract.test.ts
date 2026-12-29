import assert from "node:assert/strict";
import test from "node:test";
import { buildXlsx } from "../src/modules/reports/report.export.js";

const expectedHeaders = [
  "Placa", "Marca", "Modelo", "DRV", "Chassi", "Entrada", "Saída", "UOP", "Pátio", "Status do Veículo",
  "Nome", "CPF/CNPJ", "Nome", "CPF/CNPJ", "Quant.", "Valor", "Quant.", "Valor", "Quant.", "Valor",
  "Quant.", "Valor", "Quant.", "Valor", "Quant.", "Valor", "Quant.", "Valor", "Obs", "Valor Recebido",
  "Chave DF-e", "Número do DF-e", "Emissão do DF-e", "Obs. do DF-e", "Número do CT-e", "Hora do Chamado",
  "Hora da Chegada", "KM Percorrido", "Link DF-e / Chave", "Link DF-e", "Link DF-e", "Link DF-e",
];

const expectedFooters = [
  "Quantidade de Veículos Recolhidos no Período",
  "Quantidade de Veículos Liberados no Período",
  "Veículos em Pátio",
  "Valores Recebidos",
];

const period = { from: "2026-11-01", through: "2026-11-30" };
const totals = { collected: 17, released: 0, inYard: 4, receivedCents: -1005n };

function readStoredXlsx(buffer: Buffer): Map<string, string> {
  const parts = new Map<string, string>();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(buffer.readUInt16LE(offset + 8), 0);
    const size = buffer.readUInt32LE(offset + 18);
    const nameStart = offset + 30;
    const nameEnd = nameStart + buffer.readUInt16LE(offset + 26);
    const contentStart = nameEnd + buffer.readUInt16LE(offset + 28);
    offset = contentStart + size;
    parts.set(buffer.toString("utf8", nameStart, nameEnd), buffer.toString("utf8", contentStart, offset));
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
  return parts;
}

function sheetXml(parts: Map<string, string>): string {
  const xml = parts.get("xl/worksheets/sheet1.xml");
  assert.ok(xml);
  return xml;
}

function xmlRows(xml: string): string[][] {
  const entities: Readonly<Record<string, string>> = {
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'",
  };
  return Array.from(xml.matchAll(/<row r="\d+">(.*?)<\/row>/gs), ([, row]) => {
    assert.ok(row);
    const cells = Array.from(row.matchAll(/<c r="[A-Z]+\d+" t="inlineStr"><is><t(?: xml:space="preserve")?>(.*?)<\/t><\/is><\/c>/gs),
      ([, value]) => value!.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => entities[entity]!));
    assert.equal(cells.length, Array.from(row.matchAll(/<c /g)).length);
    return cells;
  });
}

function mergeRefs(xml: string): string[] {
  return Array.from(xml.matchAll(/<mergeCell ref="([^"]+)"\/>/g), ([, ref]) => ref!);
}

test("regressão buildXlsx preserva cabeçalho único, inlineStr e escape", () => {
  const xml = sheetXml(readStoredXlsx(buildXlsx(["Código", "Total"], [["000012", "<&"], ["-10.50", ""]])));
  assert.deepEqual(xmlRows(xml), [["Código", "Total"], ["000012", "<&"], ["'-10.50", ""]]);
  assert.deepEqual(mergeRefs(xml), []);
  assert.match(xml, /<c r="B2" t="inlineStr"><is><t>&lt;&amp;<\/t>/);
});

test("T-MO-01 writer posiciona títulos e grupos conforme fixture do PHP", async () => {
  // Medida sobre o writer existente antes de ligar o contrato mensal.
  const probe = buildXlsx(["Grupo", ""], [["Nome", "CPF/CNPJ"]], { merges: ["A1:B1"] });
  assert.deepEqual(mergeRefs(sheetXml(readStoredXlsx(probe))), ["A1:B1"]);

  const { buildMonthlyAuthorityXlsx } = await import("../src/modules/reports/monthly-authority.export.js");
  const { monthlyAuthorityColumns, monthlyAuthorityGroups } = await import("../src/modules/reports/monthly-authority.types.js");
  const xml = sheetXml(readStoredXlsx(buildMonthlyAuthorityXlsx({ period, totals, rows: [] })));
  const rows = xmlRows(xml);
  assert.ok(rows.every((row) => row.length === 42));
  assert.equal(monthlyAuthorityColumns.length, 42);
  assert.equal(new Set(monthlyAuthorityColumns.map(({ key }) => key)).size, 42);
  assert.equal(monthlyAuthorityGroups.length, 7);
  assert.deepEqual(rows[0], ["RELATÓRIO MENSAL DE INFORMAÇÕES", ...Array(41).fill("")]);
  assert.deepEqual(rows[1], ["Período de 01/11/2026 a 30/11/2026", ...Array(41).fill("")]);
  assert.deepEqual(rows[2], [
    ...Array(10).fill(""), "Dados do Proprietário", "", "Dados do Condutor/Responsável", "",
    "Acionamento de Guincho", "", "Diária", "", "Deslocamento", "", "Hora Transbordo", "",
    "Hora Destombamento/Içamento", "", "Diária Carga de Alto Valor", "", "Condução por Motorista", "",
    ...Array(14).fill(""),
  ]);
  assert.deepEqual(rows[3], expectedHeaders);
  assert.deepEqual(mergeRefs(xml).slice(0, 11), [
    "A1:AP1", "A2:AP2", "K3:L3", "M3:N3", "O3:P3", "Q3:R3", "S3:T3",
    "U3:V3", "W3:X3", "Y3:Z3", "AA3:AB3",
  ]);
});

test("T-MO-02 G2 · XLSX marca somente a ficha parcial e conserva o valor comprovado", async () => {
  const { buildMonthlyAuthorityXlsx } = await import("../src/modules/reports/monthly-authority.export.js");
  const { projectMonthlyAuthorityRow } = await import("../src/modules/reports/monthly-authority.types.js");
  const first = projectMonthlyAuthorityRow({ plate: "PARCIAL", receivedAmount: 10_000n }, "America/Sao_Paulo");
  const second = projectMonthlyAuthorityRow({ plate: "COMPLETA", receivedAmount: 5000n }, "America/Sao_Paulo");
  const parts = readStoredXlsx(buildMonthlyAuthorityXlsx({
    period, totals: { ...totals, receivedCents: 15_000n },
    rows: [{ ...first, receiptsPartial: true }, second], coverage: { receiptsPartial: true },
  }));
  const xml = sheetXml(parts);
  assert.match(xml.match(/<c r="AD5"[^>]*>.*?<\/c>/)?.[0] ?? "", /<c r="AD5" s="1" t="inlineStr"><is><t>100,00<\/t>/);
  assert.match(xml, /<c r="AD6" t="inlineStr"><is><t>50,00<\/t>/);
  assert.match(xml, /<c r="E10" t="inlineStr"><is><t>150,00<\/t>/);
  assert.match(xml, /Cobertura parcial de valores recebidos\./);
  assert.match(xml, /A coluna Valor Recebido destaca as fichas com cobertura parcial\./);
  assert.match(parts.get("xl/styles.xml") ?? "", /<cellXfs count="2">/);
});

test("T-MO-02 writer conserva posição, zeros, centavos, textos inertes e quatro rodapés", async () => {
  const { buildMonthlyAuthorityXlsx } = await import("../src/modules/reports/monthly-authority.export.js");
  const { projectMonthlyAuthorityRow } = await import("../src/modules/reports/monthly-authority.types.js");
  const longId = "00000123456789012345678901234567890123456789";
  const longText = "  " + "observação <&> ".repeat(200) + "  ";
  const row = projectMonthlyAuthorityRow({
    plate: "=1+1",
    make: "+marca",
    model: "-modelo",
    drv: longId,
    chassis: "@chassi",
    entryDate: new Date("2026-11-02T01:59:59Z"),
    exitDate: "0000-00-00",
    ownerDocument: "00012345678",
    l1Quantity: "0",
    l1Amount: 0n,
    l2Quantity: "1.250",
    l2Amount: 123456789012345678901n,
    notes: longText,
    receivedAmount: -1005n,
    fiscalKey: longId,
    fiscalNumber: "00042",
    fiscalIssueDate: "2026-11-03",
    callTime: "00:00",
    distanceKm: "0.000",
    fiscalLink1: "https://example.org/doc?a=1&b=2",
  }, "America/Sao_Paulo");

  const expected = [
    "=1+1", "+marca", "-modelo", longId, "@chassi", "01/11/2026", null, null, null, null,
    null, "00012345678", null, null, "0", "0,00", "1,25", "1234567890123456789,01",
    ...Array(10).fill(null), longText, "-10,05", longId, "00042", "03/11/2026", null, null,
    "00:00:00", null, "0", "https://example.org/doc?a=1&b=2", null, null, null,
  ];
  assert.deepEqual(Object.values(row), expected);

  const parts = readStoredXlsx(buildMonthlyAuthorityXlsx({
    period, totals, rows: [row], groupLabels: { L3: "=deslocamento", L7: "" },
    coverage: { receiptsPartial: true },
  }));
  const xml = sheetXml(parts);
  const rows = xmlRows(xml);
  assert.equal(rows.length, 10);
  assert.ok(rows.every((cells) => cells.length === 42));
  assert.equal(rows[2]?.[18], "'=deslocamento");
  assert.equal(rows[2]?.[26], "");
  const inert = expected.map((cell) => cell ?? "");
  for (const index of [0, 1, 2, 4]) inert[index] = "'" + inert[index];
  assert.deepEqual(rows[4], inert);
  assert.deepEqual(rows.slice(5, 9), expectedFooters.map((label, index) => [
    label, "", "", "", ["17", "0", "4", "-10,05"][index], ...Array(37).fill(""),
  ]));
  assert.deepEqual(mergeRefs(xml).slice(11, 15), ["A6:D6", "A7:D7", "A8:D8", "A9:D9"]);
  assert.equal(mergeRefs(xml).filter((ref) => /^A\d+:D\d+$/.test(ref)).length, 4);
  assert.match(xml, /<c r="E9" t="inlineStr"><is><t>-10,05<\/t>/);
  assert.match(rows[9]?.[0] ?? "", /Cobertura parcial de valores recebidos/);
  assert.deepEqual([...parts.keys()].sort(), [
    "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml",
  ]);
  for (const part of parts.values()) {
    assert.doesNotMatch(part, /<f(?:\s|>)|<hyperlinks?\b|TargetMode="External"|<!DOCTYPE|<!ENTITY|vbaProject/i);
  }
});
