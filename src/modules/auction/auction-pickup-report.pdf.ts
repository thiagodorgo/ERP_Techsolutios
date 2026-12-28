import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import type { PickupProjection } from "./auction-pickup-report.export.js";

type PickupRow = PickupProjection["items"][number];

export type PickupPrintOptions = {
  readonly hasSectors?: boolean;
  readonly showChassis?: boolean;
  readonly organizationName?: string;
  readonly matrixDocument?: string;
  readonly address?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly issuedAt?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly logo?: { readonly jpeg: Buffer; readonly width: number; readonly height: number };
};

const WIDTH = 595.28;
const HEIGHT = 841.89;
const BOTTOM = HEIGHT - 20;
const TITLE = "Relação de Veículos Leiloados";
const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: BUSINESS_TIMEZONE });
const percentFormat = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Column = { label: string; weight: number; value: (row: PickupRow) => string | null | undefined };

const ownerColumn: Column = { label: "Proprietário", weight: 77, value: (row) => row.owner_name };

export function pickupPdfOwnerColumn({ showChassis }: Pick<PickupPrintOptions, "showChassis"> = {}): Column | undefined {
  return showChassis ? undefined : ownerColumn;
}

function columnsFor(print: PickupPrintOptions): Column[] {
  const removal = { label: "Docto.Remoção", weight: 88, value: (row: PickupRow) => row.removal_document };
  const columns: Column[] = [
    { label: "Placa", weight: 41, value: (row) => row.plate },
    { label: "Lacre", weight: 37, value: (row) => row.seal },
    { label: "Fabricante", weight: 62, value: (row) => row.vehicle_brand },
    { label: "Modelo", weight: 67, value: (row) => row.vehicle_model },
  ];
  if (!print.hasSectors) columns.push({ label: "Cor", weight: 34, value: (row) => row.vehicle_color });
  columns.push(pickupPdfOwnerColumn(print) ?? removal);
  if (print.hasSectors) {
    columns.push(
      { label: "UOP", weight: 60, value: (row) => row.uop_name },
      { label: "Pátio", weight: 57, value: (row) => row.yard_name },
    );
  } else if (!print.showChassis) {
    columns.push(removal);
  }
  columns.push(
    print.showChassis
      ? { label: "N.Chassi", weight: 64, value: (row) => row.vehicle_chassis }
      : { label: "Status", weight: 61, value: (row) => row.process_status === "TRANSFERRED_OUT" ? "Liberado por Leilão" : row.process_status },
    { label: "Entrada", weight: 48, value: (row) => displayDate(row.entered_at) },
    { label: "Saída", weight: 42, value: (row) => displayDate(row.released_at) },
    { label: "DF-e", weight: 46, value: (row) => row.dfe?.number },
  );
  return columns;
}

function displayDate(value: string | null | undefined): string {
  if (!value) return "";
  // Datas civis do filtro já são locais. Datas das linhas são instantes.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split("-").reverse().join("/");
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : dateFormat.format(date);
}

const winAnsi = new Map(Array.from({ length: 256 }, (_, index) => [
  new TextDecoder("windows-1252").decode(Uint8Array.of(index)), index,
] as const));

function pdfText(value: string): string {
  const bytes = Array.from(value.normalize("NFC"), (character) => winAnsi.get(character) ?? 63);
  return Buffer.from(bytes).toString("hex");
}

function textWidth(value: string, size: number): number {
  let width = 0;
  for (const character of value.normalize("NFD").replace(/\p{Mark}/gu, "")) {
    if ("ijlI.,'!:;| frt".includes(character)) width += 0.38;
    else if ("MW@%".includes(character)) width += 1;
    else if (/[A-Z]/.test(character)) width += 0.78;
    else width += 0.60;
  }
  return width * size;
}

function wrap(value: string, width: number, size: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of value.trim().split(/\s+/u)) {
    const next = line ? line + " " + word : word;
    if (textWidth(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const character of word) {
      if (textWidth(line + character, size) > width) {
        lines.push(line);
        line = "";
      }
      line += character;
    }
  }
  return [...lines, line];
}

type CellRow = { readonly cells: string[][]; readonly height: number };

function measureRow(values: readonly string[], widths: readonly number[], size: number): CellRow {
  const cells = values.map((value, index) => wrap(value, widths[index] - 8, size));
  return { cells, height: Math.max(...cells.map((lines) => lines.length)) * (size + 2) + 10 };
}

function textAt(value: string, x: number, y: number, size: number, bold = false): string {
  return `BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${(HEIGHT - y).toFixed(2)} Tm <${pdfText(value)}> Tj ET`;
}

function pageHeader(print: PickupPrintOptions): string[] {
  const commands = ["0.16 g"];
  if (print.logo) commands.push(`q 70 0 0 70 20 ${HEIGHT - 85} cm /Logo Do Q`);
  const start = displayDate(print.periodStart);
  const end = displayDate(print.periodEnd);
  const fields: [string | undefined, number, number, number][] = [
    [print.organizationName, 130, 26, 16],
    [print.matrixDocument && `CNPJ: ${print.matrixDocument}`, 130, 37, 8],
    [print.issuedAt && `Emitido em ${displayDate(print.issuedAt)}`, 465, 37, 8],
    [print.address, 130, 45, 8],
    [print.phone, 130, 53, 8],
    [print.email, 130, 61, 8],
    [TITLE, 130, 87, 16],
    [(start || end) && `Período: ${start} até ${end}`, 130, 100, 8],
  ];
  for (const [value, x, y, size] of fields) {
    if (value) commands.push(textAt(value, x, y, size, size === 16));
  }
  return commands;
}

export function buildPickupPdf({ items, print = {} }: PickupProjection): Buffer {
  const pages: string[][] = [];
  let commands: string[] = [];
  let y = 110;
  const startPage = () => {
    commands = pageHeader(print);
    pages.push(commands);
    y = 110;
  };

  const drawTable = (left: number, widths: readonly number[], headers: string[], rows: readonly string[][],
    rowSize: number, headerSize: number, alignTotals = false) => {
    const header = measureRow(headers, widths, headerSize);
    const body = rows.map((row) => measureRow(row, widths, rowSize));
    const draw = (row: CellRow, size: number, fill: string, heading: boolean) => {
      let x = left;
      row.cells.forEach((lines, index) => {
        const width = widths[index];
        commands.push(`${fill} g 0.17 0.24 0.31 RG 0.55 w ${x.toFixed(2)} ${(HEIGHT - y - row.height).toFixed(2)} ${width.toFixed(2)} ${row.height} re B`);
        commands.push(heading ? "1 g" : "0.20 g");
        lines.forEach((line, lineIndex) => {
          const inset = alignTotals && index > 0 ? width - 4 - textWidth(line, size) : 4;
          commands.push(textAt(line, x + inset, y + size + 5 + lineIndex * (size + 2), size, heading));
        });
        x += width;
      });
      y += row.height;
    };
    const drawHeader = () => draw(header, headerSize, "0.392", true);
    if (y + header.height + (body[0]?.height ?? 0) > BOTTOM) startPage();
    drawHeader();
    body.forEach((row, index) => {
      if (y + row.height > BOTTOM) {
        startPage();
        drawHeader();
      }
      draw(row, rowSize, index % 2 === 0 ? "0.847" : "0.980", false);
    });
  };

  startPage();
  const columns = columnsFor(print);
  const weight = columns.reduce((sum, column) => sum + column.weight, 0);
  const rows = items.map((item) => columns.map((column) => column.value(item) ?? ""));
  drawTable(10, columns.map((column) => column.weight * (WIDTH - 20) / weight),
    columns.map((column) => column.label), rows, 5, 8);

  const counts = new Map<string | null, number>();
  for (const item of items) {
    const type = item.vehicle_type?.trim() || null;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const totals = Array.from(counts, ([type, count]) => [
    type ?? "Não informado", String(count), percentFormat.format(count * 100 / items.length),
  ]);
  totals.push(["Total de Veículos:", String(items.length), items.length ? "100" : "0"]);
  y += 10;
  drawTable(250, [225, 55, WIDTH - 540], ["Tipo de Veículo", "Quant.", "%"], totals, 7, 7, true);
  return serializePdf(pages, print.logo);
}

function serializePdf(pages: readonly string[][], logo: PickupPrintOptions["logo"]): Buffer {
  const objects: (string | Buffer)[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  ];
  if (logo) {
    objects.push(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.jpeg.length} >>\nstream\n`),
      logo.jpeg,
      Buffer.from("\nendstream"),
    ]));
  }
  const kids = pages.map((commands) => {
    const page = objects.length + 1;
    const stream = commands.join("\n") + "\n";
    const xObjects = logo ? " /XObject << /Logo 5 0 R >>" : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xObjects} >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    );
    return `${page} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  const header = Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1");
  const offsets: string[] = ["0000000000 65535 f \n"];
  let offset = header.length;
  const body = objects.map((content, index) => {
    const object = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      typeof content === "string" ? Buffer.from(content) : content,
      Buffer.from("\nendobj\n"),
    ]);
    offsets.push(`${String(offset).padStart(10, "0")} 00000 n \n`);
    offset += object.length;
    return object;
  });
  const trailer = `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return Buffer.concat([header, ...body, Buffer.from(trailer)]);
}
