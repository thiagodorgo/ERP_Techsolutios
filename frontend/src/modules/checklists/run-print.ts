import { textWidth, wrapWords } from "../../lib/metrica-helvetica";
import { SAO_PAULO_TIME_ZONE } from "../../lib/sao-paulo-day";
import { apiRequest } from "../../services/api/client";
import { apiOptions, type OverviewPhoto } from "./checklist-overview";
import { formatCollectionFuel, formatCollectionOdometer } from "./collection-instruments";
import type { ChecklistApiContext } from "./types";

// A folha impressa da vistoria de OS. O servidor entrega os dados; aqui cada um ganha lugar na página A4, em pt, na
// ordem dos impressos de entrada e de saída. A quebra é calculada antes de imprimir: linha e foto nunca saem cortadas.

export type RunPrint = {
  readonly runId: string;
  readonly title: string;
  readonly checklistName: string;
  readonly typeLabel: string;
  readonly statusLabel: string;
  readonly workOrderCode: string | null;
  readonly yardName: string | null;
  readonly inspectorName: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly letterhead: {
    readonly yardId: string | null;
    readonly legalName: string;
    readonly document: string;
    readonly address: string;
    readonly phone: string;
    readonly email: string;
  };
  readonly vehicle: { readonly plate: string | null; readonly model: string | null; readonly color: string | null };
  readonly instruments: { readonly odometerKm: number | null; readonly fuelLevel: string | null } | null;
  readonly items: readonly { readonly label: string; readonly answer: string | null }[];
  readonly damages: readonly { readonly label: string; readonly type: string; readonly description: string | null }[];
  readonly photos: readonly OverviewPhoto[];
  readonly missingPhotos: readonly string[];
  readonly observations: readonly { readonly label: string; readonly text: string }[];
  readonly acknowledgements: readonly {
    readonly name: string | null;
    readonly message: string;
    readonly observation: string | null;
    readonly at: string;
    readonly signatureAttachmentId: string | null;
  }[];
  readonly signatures: readonly {
    readonly label: string;
    readonly name: string | null;
    readonly status: "signed" | "refused" | "missing";
    readonly attachmentId: string | null;
  }[];
};

export async function getRunPrint(context: ChecklistApiContext, runId: string): Promise<RunPrint> {
  const response = await apiRequest<{ data: RunPrint }>(`/checklist-runs/${encodeURIComponent(runId)}/print`, apiOptions(context));
  return response.data;
}

/** As imagens que a folha usa: fotos guardadas, assinaturas e desenho da ciência. */
export function runPrintImageIds(print: RunPrint): readonly string[] {
  const ids = [
    ...print.photos.filter((photo) => photo.status === "available").map((photo) => photo.id),
    ...print.acknowledgements.map((item) => item.signatureAttachmentId),
    ...print.signatures.map((item) => item.attachmentId),
  ];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

export type PrintMark =
  | { readonly kind: "text"; readonly x: number; readonly y: number; readonly text: string; readonly size: number; readonly bold: boolean; readonly wordSpacing: number }
  | { readonly kind: "line"; readonly x1: number; readonly x2: number; readonly y: number }
  | { readonly kind: "frame"; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly kind: "image"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly id: string | null; readonly label: string };

/** Um pedaço que nunca se divide entre páginas. `withNext` prende o título ao que vem depois dele. */
type Block = { readonly height: number; readonly withNext?: boolean; readonly draw: (top: number) => readonly PrintMark[] };

const LEFT = 30;
const RIGHT = 570;
const WIDTH = RIGHT - LEFT;
export const PAGE_TOP = 122;
export const PAGE_BOTTOM = 806;
const LINE = 11;
const SIZE = 8;

const text = (x: number, y: number, value: string, options: { readonly size?: number; readonly bold?: boolean; readonly wordSpacing?: number } = {}): PrintMark => ({
  kind: "text", x, y, text: value, size: options.size ?? SIZE, bold: options.bold ?? false, wordSpacing: options.wordSpacing ?? 0,
});

/** A métrica de quebra é a do texto comum; o negrito é mais largo e quebra um pouco antes. */
const wrap = (value: string, width: number, bold = false) => value.split(/\r?\n/).flatMap((line) => wrapWords(line, bold ? width * 0.92 : width, SIZE));

/** Texto de uma linha só: o que passaria da largura sai menor, nunca cortado. */
export const fitSize = (value: string, width: number, size: number = SIZE) => Math.min(size, (size * width) / Math.max(textWidth(value, size), 1));

const section = (title: string): Block => ({
  height: 26,
  withNext: true,
  draw: (top) => [{ kind: "line", x1: 20, x2: 580, y: top + 5 }, text(LEFT, top + 19, title, { size: 12, bold: true })],
});

const sentence = (value: string): Block[] => wrap(value, WIDTH).map((line) => ({ height: LINE, draw: (top) => [text(LEFT, top + 8, line)] }));

/** Texto corrido justificado; a última linha de cada parágrafo fica solta. Cada linha é um bloco: o parágrafo passa de página. */
function paragraph(value: string): Block[] {
  return value.split(/\r?\n/).flatMap((part) => {
    const lines = wrapWords(part, WIDTH, SIZE);
    return lines.map((line, index): Block => {
      const gaps = line.split(" ").length - 1;
      const wordSpacing = index < lines.length - 1 && gaps > 0 ? (WIDTH - textWidth(line, SIZE)) / gaps : 0;
      return { height: LINE, draw: (top) => [text(LEFT, top + 8, line, { wordSpacing })] };
    });
  });
}

type Field = { readonly label: string; readonly value: string | null };

/** Rótulo e valor em colunas; a altura da linha é a do valor mais comprido. */
function fieldRows(fields: readonly Field[], columns: number, labelShare?: number): Block[] {
  const gap = 12;
  const width = (WIDTH - gap * (columns - 1)) / columns;
  const cells = fields.map(({ label, value }) => {
    const labelWidth = labelShare ? width * labelShare : Math.min(textWidth(`${label}: `, SIZE) + 3, width * 0.6);
    return { labelWidth, labels: wrap(`${label}:`, labelWidth), values: wrap(value ?? "—", width - labelWidth, true) };
  });
  return chunk(cells, columns).map((row) => ({
    height: LINE * Math.max(...row.map(({ labels, values }) => Math.max(labels.length, values.length))) + 1,
    draw: (top) => row.flatMap(({ labelWidth, labels, values }, column) => {
      const x = LEFT + column * (width + gap);
      return [
        ...labels.map((line, index) => text(x, top + 8 + index * LINE, line)),
        ...values.map((line, index) => text(x + labelWidth, top + 8 + index * LINE, line, { bold: true })),
      ];
    }),
  }));
}

const PHOTO = { columns: 3, width: 172, height: 124, gap: 12 } as const;
const STAGE = { before: "Antes", after: "Depois" } as const;

function photoRows(photos: readonly OverviewPhoto[]): Block[] {
  return chunk(photos, PHOTO.columns).map((row) => {
    const captions = row.map((photo) => wrap(photo.stage ? `${photo.label} · ${STAGE[photo.stage]}` : photo.label, PHOTO.width));
    return {
      height: PHOTO.height + 6 + LINE * Math.max(...captions.map((lines) => lines.length)),
      draw: (top) => row.flatMap((photo, column) => {
        const x = LEFT + column * (PHOTO.width + PHOTO.gap);
        return [
          { kind: "image", x, y: top, width: PHOTO.width, height: PHOTO.height, id: photo.status === "available" ? photo.id : null, label: photo.label } as const,
          ...captions[column]!.map((line, index) => text(x, top + PHOTO.height + 10 + index * LINE, line)),
        ];
      }),
    };
  });
}

type SignatureBox = { readonly label: string; readonly name: string | null; readonly refused: boolean; readonly imageId: string | null };

/** Dois quadros por linha, como nos impressos do pátio; três quando são mais, para caber na folha. */
function signatureRows(signatures: readonly SignatureBox[]): Block[] {
  const { columns, width, step } = signatures.length > 2 ? { columns: 3, width: 172, step: 184 } : { columns: 2, width: 250, step: 290 };
  return chunk(signatures, columns).map((row) => ({
    height: 98,
    draw: (top) => row.flatMap(({ label, name, refused, imageId }, column) => {
      const x = LEFT + column * step;
      const inner = width - 20;
      return [
        { kind: "frame", x, y: top, width: width, height: 90 } as const,
        text(x + 10, top + 13, `${label}:`, { size: fitSize(`${label}:`, inner) }),
        ...(imageId ? [{ kind: "image", x: x + 10, y: top + 20, width: inner, height: 48, id: imageId, label } as const] : []),
        ...(refused ? [text(x + 10, top + 45, "Recusou-se a assinar", { bold: true })] : []),
        { kind: "line", x1: x + 10, x2: x + width - 10, y: top + 72 } as const,
        ...(name ? [text(x + 10, top + 83, name, { size: fitSize(name, inner) })] : []),
      ];
    }),
  }));
}

function chunk<T>(list: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, index * size + size));
}

const DATE_TIME = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const printDateTime = (value: string | null) => (value ? DATE_TIME.format(new Date(value)).replace(",", "") : null);

function runBlocks(print: RunPrint): Block[] {
  const { vehicle, instruments } = print;
  const signatures: SignatureBox[] = print.signatures.length > 0
    ? print.signatures.map((item) => ({ label: item.label, name: item.name, refused: item.status === "refused", imageId: item.attachmentId }))
    // O modelo sem campo de assinatura sai com os dois quadros do impresso, para assinar no papel.
    : [
        { label: "Assinatura do Vistoriador", name: print.inspectorName, refused: false, imageId: null },
        { label: "Assinatura do Condutor", name: null, refused: false, imageId: null },
      ];
  const drawings: SignatureBox[] = print.acknowledgements
    .filter((item) => item.signatureAttachmentId)
    .map((item) => ({ label: "Assinatura da ciência", name: item.name, refused: false, imageId: item.signatureAttachmentId }));
  return [
    { height: 22, withNext: true, draw: (top) => [text(LEFT, top + 13, "Dados do Veículo", { size: 12, bold: true })] },
    ...fieldRows([
      { label: "OS", value: print.workOrderCode ?? "Avulsa" },
      { label: "Placa", value: vehicle.plate },
      { label: "Modelo", value: vehicle.model },
      { label: "Cor", value: vehicle.color },
      ...(instruments ? [
        { label: "Km", value: formatCollectionOdometer(instruments.odometerKm) },
        { label: "Combustível", value: formatCollectionFuel(instruments.fuelLevel) },
      ] : []),
    ], 3),
    section("Dados da Vistoria"),
    ...fieldRows([
      { label: "Checklist", value: print.checklistName },
      { label: "Tipo", value: print.typeLabel },
      { label: "Situação", value: print.statusLabel },
      { label: "Vistoriador", value: print.inspectorName },
      { label: "Pátio", value: print.yardName },
      { label: "Início", value: printDateTime(print.startedAt) },
      { label: "Conclusão", value: printDateTime(print.completedAt) },
    ], 3),
    ...(print.items.length > 0 ? [section("Itens da Vistoria"), ...fieldRows(print.items.map(({ label, answer }) => ({ label, value: answer })), 2, 0.6)] : []),
    section("Avarias"),
    ...(print.damages.length > 0
      ? print.damages.flatMap(({ label, type, description }, index) => sentence(`${index + 1}. ${type}: ${description ?? "sem descrição"} (${label}).`))
      : sentence("Nenhuma avaria registrada.")),
    section("Fotos"),
    ...(print.photos.length > 0 ? photoRows(print.photos) : sentence("Nenhuma foto registrada.")),
    ...(print.missingPhotos.length > 0 ? sentence(`Fotos não registradas: ${print.missingPhotos.join(", ")}.`) : []),
    section("Observações"),
    ...(print.observations.length > 0
      ? print.observations.flatMap(({ label, text: value }) => [...subtitle(`${label}:`), ...paragraph(value)])
      : sentence("Nenhuma observação registrada.")),
    ...(print.acknowledgements.length > 0 ? [section("Ciência")] : []),
    ...print.acknowledgements.flatMap((item) => [
      ...subtitle(`${item.name ?? "Responsável"}, em ${printDateTime(item.at)}`),
      ...paragraph(item.message),
      ...(item.observation ? paragraph(`Observação: ${item.observation}`) : []),
    ]),
    section("Assinaturas"),
    ...signatureRows([...signatures, ...drawings]),
  ];
}

const subtitle = (value: string): Block[] =>
  wrap(value, WIDTH, true).map((line) => ({ height: 13, withNext: true, draw: (top) => [text(LEFT, top + 9, line, { bold: true })] }));

/** Distribui os blocos nas páginas: o que não cabe inteiro começa a página seguinte, e o título vai junto do seu conteúdo. */
export function layoutRunPrint(print: RunPrint): readonly (readonly PrintMark[])[] {
  const blocks = runBlocks(print);
  const pages: PrintMark[][] = [[]];
  let top = PAGE_TOP;
  blocks.forEach((block, index) => {
    let needed = block.height;
    for (let next = index; blocks[next]?.withNext && blocks[next + 1]; next += 1) needed += blocks[next + 1]!.height;
    if (top + needed > PAGE_BOTTOM && top > PAGE_TOP) {
      pages.push([]);
      top = PAGE_TOP;
    }
    pages.at(-1)!.push(...block.draw(top));
    top += block.height;
  });
  return pages;
}
