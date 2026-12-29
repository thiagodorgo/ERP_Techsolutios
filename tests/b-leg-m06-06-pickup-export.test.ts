import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAuctionPickupExport } from "../src/modules/auction/auction-pickup-report.export.js";
import { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";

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
    vehicle_type: null, removal_document: null, vehicle_chassis: null, process_status: "TRANSFERRED_OUT",
    owner_name: null, uop_name: null,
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
    [[row(1, null)], false, ""],
    [[row(1, "0.00")], false, "0.00"],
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

function pdfPages(body: Buffer): string[][] {
  const pdf = body.toString("ascii");
  assert.match(pdf, /^%PDF-1\.4\n/);
  const xref = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)?.[1]);
  assert.equal(pdf.slice(xref, xref + 4), "xref");
  const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n /gm)];
  offsets.forEach(([, offset], index) => assert.ok(pdf.startsWith(`${index + 1} 0 obj\n`, Number(offset))));
  const pages = [...pdf.matchAll(/\/Type \/Page\b[^\n]+\/Contents (\d+) 0 R/g)];
  assert.match(pdf, new RegExp(`/Count ${pages.length}\\b`));
  return pages.map(([, content]) => {
    const stream = new RegExp(`^${content} 0 obj\\n<< /Length (\\d+) >>\\nstream\\n`, "m").exec(pdf);
    assert.ok(stream);
    const from = stream.index + stream[0].length;
    const end = from + Number(stream[1]);
    assert.ok(pdf.startsWith("endstream", end));
    return Array.from(pdf.slice(from, end).matchAll(/<([0-9a-f]*)> Tj/g), ([, hex]) =>
      new TextDecoder("windows-1252").decode(Buffer.from(hex, "hex")),
    );
  });
}

test("T-A07 PDF mantém a ordem em todas as páginas e reconcilia o quadro do legado", () => {
  const items = Array.from({ length: 205 }, (_, index) => ({
    ...row(205 - index, index === 0 ? "987654.32" : null),
    seal: `LAC-${205 - index}`,
    vehicle_type: index < 103 ? "Automóvel" : index < 204 ? "Motocicleta" : null,
    removal_document: "DRV-77",
    vehicle_chassis: "CHASSI-77",
    process_status: "TRANSFERRED_OUT",
    owner_name: null,
    uop_name: "Unidade de Teste",
  }));
  const projection = {
    items, money_restricted: true,
    print: { showChassis: true, hasSectors: true, organizationName: "Organização de Teste", matrixDocument: "00.000.000/0000-00" },
  };
  const file = buildAuctionPickupExport("pdf", projection);
  assert.deepEqual([file.contentType, file.fileName, file.rowCount], ["application/pdf", "retirados-leilao.pdf", 205]);
  const pages = pdfPages(file.body);
  assert.ok(pages.length >= 3);
  for (const page of pages) {
    assert.deepEqual(page.slice(0, 3), ["Organização de Teste", "CNPJ: 00.000.000/0000-00", "Relação de Veículos Leiloados"]);
  }
  const labels = ["Placa", "Lacre", "Fabricante", "Modelo", "Docto.Remoção", "UOP", "Pátio", "N.Chassi", "Entrada", "Saída", "DF-e"];
  const rendered = pages.flatMap((page) => {
    const start = page.indexOf("Placa");
    if (start === -1) return [];
    assert.deepEqual(page.slice(start, start + labels.length), labels);
    const end = page.indexOf("Tipo de Veículo");
    return page.slice(start + labels.length, end === -1 ? undefined : end);
  });
  const csv = csvRows(projection);
  assert.deepEqual(worksheetRows(buildAuctionPickupExport("xlsx", projection).body), csv);
  assert.deepEqual(rendered.filter((value) => value.startsWith("LAC-")), csv.slice(1, -1).map((line) => line[1]));
  assert.deepEqual(rendered, csv.slice(1, -1).flatMap((line) => [
    line[2], line[1], line[3], line[4], "DRV-77", "Unidade de Teste", line[6],
    "CHASSI-77", "", "01/01/2026", line[11],
  ]));
  assert.ok(csv.every((line, index) => index === 0 || line[15] === ""));
  const all = pages.flat();
  assert.ok(!all.includes("987654.32"));
  assert.deepEqual(all.slice(all.indexOf("Tipo de Veículo")), [
    "Tipo de Veículo", "Quant.", "%", "Automóvel", "103", "50,24",
    "Motocicleta", "101", "49,27", "Não informado", "1", "0,49", "Total de Veículos:", "205", "100",
  ]);
});

test("T-A07 PDF usa a projeção mascarada da lista e preserva o molde sem setores", async () => {
  const service = new AuctionPickupReportService({
    async list() {
      return {
        items: [{
          id: "pickup", processId: "process", eventId: null, lotNumber: null, seal: "X",
          plate: "TST0A00", brand: "Marca", model: "Modelo", color: "Cor",
          vehicleType: "Automóvel", removalDocument: "DRV-77", chassis: "CHASSI-77",
          processStatus: "TRANSFERRED_OUT", ownerName: "Pessoa Sintética", ownerPartyId: "owner", uopName: null,
          yardId: null, yardName: null, branchId: null, branchName: null, enteredAt: null,
          releasedAt: new Date("2026-01-02T13:00:00Z"), dfe: null, transportModality: null,
          soldAmount: "987654.32",
        }],
        total: 1,
        summary: { exactTotal: "987654.32" },
      };
    },
  }, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, async (_actor, ids) => {
    assert.deepEqual(ids, ["owner"]);
  });
  const actor = {
    tenantId: "tenant", userId: "user", roles: [],
    permissions: ["impound:read", "screen:patios.auctions"] as const, explicitPermissions: true,
  };
  const restricted = await service.list(actor, {});
  const permitted = await service.list({ ...actor, permissions: [...actor.permissions, "parties:read_personal"] }, {});
  assert.deepEqual(restricted.items, permitted.items.map((item) => ({ ...item, owner_name: null })));
  assert.equal(restricted.items[0]?.sold_amount, null);
  const [restrictedPage] = pdfPages(buildAuctionPickupExport("pdf", restricted).body);
  const [permittedPage] = pdfPages(buildAuctionPickupExport("pdf", permitted).body);
  assert.deepEqual(restrictedPage?.slice(1, 13), [
    "Placa", "Lacre", "Fabricante", "Modelo", "Cor", "Proprietário",
    "Docto.Remoção", "Status", "Entrada", "Saída", "DF-e", "TST0A00",
  ]);
  assert.deepEqual(permittedPage?.slice(12, 24), [
    "TST0A00", "X", "Marca", "Modelo", "Cor", "Pessoa Sintética", "DRV-77",
    "Liberado por", "Leilão", "", "02/01/2026", "",
  ]);
  assert.deepEqual(restrictedPage, permittedPage?.map((value) => value === "Pessoa Sintética" ? "" : value));
  assert.deepEqual(pdfPages(buildAuctionPickupExport("pdf", { ...restricted, items: [] }).body)[0]?.slice(-3),
    ["Total de Veículos:", "0", "0"]);
});
