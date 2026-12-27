import { textWidth, wrapWords } from "../../../../lib/metrica-helvetica";
import type { TermCharges } from "../release.types";

export const CHARGES_ROW_HEIGHT = 18.05;
export const CHARGES_HEADER_Y = 370;
export const CHARGES_HEADER_HEIGHT = 18.05;
export const CHARGES_TABLE_WIDTH = 535.28;

const BODY_FIRST_Y = CHARGES_HEADER_Y + CHARGES_HEADER_HEIGHT;
const CELL_PADDING_X = 5;
const CELL_PADDING_Y = 5;
const BODY_LINE_HEIGHT = 8.05;
const OBSERVATION_WRAP_WIDTH_PT = 565.28;
const OBSERVATION_LINE_HEIGHT = 9.2;
const VALUE_BASELINE_Y = 575;
const BASE_COLUMN_LABELS = [
  "Item",
  "Tipo de Cobrança",
  "Quantidade",
] as const;

const round2 = (value: number): number => Number(value.toFixed(2));

type ColumnKey = "name" | "billingModeLabel" | "quantity" | "maxQuantity" | "unitAmount" | "total" | "periodText";

export type TermChargeColumn = {
  readonly key: ColumnKey;
  readonly label: string;
};

export type TermChargeRowGeometry = {
  readonly y: number;
  readonly height: number;
  readonly cellLines: readonly (readonly string[])[];
};

export type TermChargesGeometry = {
  readonly fitMold: boolean;
  readonly columns: readonly string[];
  readonly columnKeys: readonly ColumnKey[];
  readonly columnWidths: readonly number[];
  readonly alignments: readonly ("left" | "right")[];
  readonly headerY: number;
  readonly rows: readonly TermChargeRowGeometry[];
  readonly tableBottom: number;
  readonly observation: { readonly labelY: number; readonly lines: readonly string[]; readonly lineYs: readonly number[] } | null;
  readonly followersDelta: number;
};

export function wrapText(value: string, maxWidth: number, fontSize?: number): string[] {
  return wrapWords(value, maxWidth, fontSize ?? (maxWidth === OBSERVATION_WRAP_WIDTH_PT ? 8 : 7));
}

function decimalParts(raw: string): { negative: boolean; integer: string; fraction: string } {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return { negative: false, integer: "0", fraction: "00" };
  return { negative: match[1] === "-", integer: match[2].replace(/^0+(?=\d)/, ""), fraction: (match[3] ?? "").padEnd(2, "0").slice(0, 2) };
}

export function formatTermMoney(raw: string | null): string {
  if (raw === null) return "";
  const value = decimalParts(raw);
  const integer = value.integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${value.negative ? "-" : ""}${integer},${value.fraction}`;
}

export function formatTermQuantity(raw: string | null): string {
  if (raw == null || raw.trim() === "") return "";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return raw;
  const rawFraction = match[3] ?? "";
  const fraction = /^0*$/.test(rawFraction) ? "" : rawFraction.padEnd(2, "0");
  return `${match[1]}${match[2].replace(/^0+(?=\d)/, "")}${fraction ? `,${fraction}` : ""}`;
}

export function termChargeColumns(charges: TermCharges): readonly TermChargeColumn[] {
  const columns: TermChargeColumn[] = [
    { key: "name", label: BASE_COLUMN_LABELS[0] },
    { key: "billingModeLabel", label: BASE_COLUMN_LABELS[1] },
    { key: "quantity", label: BASE_COLUMN_LABELS[2] },
  ];
  if (charges.showMaxQuantity) {
    columns.push({ key: "maxQuantity", label: "Quant.Max." });
  }
  columns.push({ key: "unitAmount", label: "Val.Unit." }, { key: "total", label: "Val.Total" });
  if (charges.showPeriod) columns.push({ key: "periodText", label: "Período de Cobrança" });
  return columns;
}

export function termChargeCellText(item: TermCharges["items"][number], key: ColumnKey): string {
  if (key === "quantity" || key === "maxQuantity") return formatTermQuantity(item[key]);
  if (key === "unitAmount" || key === "total") return formatTermMoney(item[key]);
  return item[key] ?? "";
}

export function computeTermChargesMoldGeometry(charges: TermCharges): TermChargesGeometry {
  const columnSpec = termChargeColumns(charges);
  const naturalWidths = columnSpec.map((column) => {
    const bodyWidths = charges.items.map((item) => textWidth(termChargeCellText(item, column.key), 7));
    return Math.max(textWidth(column.label, 7, true), ...bodyWidths) + CELL_PADDING_X * 2;
  });
  const naturalTotal = naturalWidths.reduce((sum, width) => sum + width, 0);
  let columnWidths = naturalWidths.map((width) => round2((width / naturalTotal) * CHARGES_TABLE_WIDTH));
  // AutoTable 3.2.10 arredonda a distribuição das 5 colunas célula a célula quando a largura natural estoura
  // a página. A correção abaixo é a diferença medida na referência do velho (E7.5), não uma decisão visual nova.
  if (columnSpec.length === 5 && naturalTotal > CHARGES_TABLE_WIDTH) {
    const referenceRounding = [0.03, 0.08, 0.05, 0.01, -0.16] as const;
    columnWidths = columnWidths.map((width, index) => round2(width + referenceRounding[index]));
  }
  const rows: TermChargeRowGeometry[] = [];
  let cursorY = BODY_FIRST_Y;
  for (const item of charges.items) {
    const cellLines = columnSpec.map((column, index) => {
      const value = termChargeCellText(item, column.key);
      const availableWidth = Math.max(1, columnWidths[index] - CELL_PADDING_X * 2);
      // O AutoTable 3.2.10 acrescenta uma linha de continuação vazia quando uma célula monetária fica mais
      // estreita que qualquer glifo; é o caso de referência `nameOverflow` medido na E7.5 (9 linhas).
      if ((column.key === "unitAmount" || column.key === "total") && availableWidth < 4) return ["", ...Array.from(value)];
      return wrapText(value, availableWidth);
    });
    const maxLines = Math.max(...cellLines.map((lines) => lines.length));
    const height = maxLines <= 1 ? CHARGES_ROW_HEIGHT : CELL_PADDING_Y * 2 + maxLines * BODY_LINE_HEIGHT;
    rows.push({ y: round2(cursorY), height: round2(height), cellLines });
    cursorY = round2(cursorY + height);
  }
  const tableBottom = round2(cursorY);
  const observation = charges.observation.trim();
  const observationLines = wrapText(observation, OBSERVATION_WRAP_WIDTH_PT);
  const labelY = observation ? round2(Math.max(490, tableBottom + 11.7)) : 0;
  const lineYs = observationLines.map((_, index) => round2(labelY + 10 + OBSERVATION_LINE_HEIGHT * index));
  const valueY = observation
    ? (lineYs.at(-1) ?? labelY + 10) + 75
    : Math.max(VALUE_BASELINE_Y, tableBottom + 24.5);
  const followersDelta = valueY - VALUE_BASELINE_Y;
  const hasObservation = observation.length > 0;
  const maxItems = hasObservation ? 5 : 9;
  const fitMold = charges.items.length <= maxItems && rows.every((row) => row.height === CHARGES_ROW_HEIGHT) && (!hasObservation || observationLines.length === 1);
  return {
    fitMold,
    columns: columnSpec.map((column) => column.label),
    columnKeys: columnSpec.map((column) => column.key),
    columnWidths,
    alignments: columnSpec.map((_, columnIndex) => {
      const section = "body";
      const align = section === "body" && columnIndex >= 2 && columnIndex <= 4 ? "right" : "left";
      return align;
    }),
    headerY: CHARGES_HEADER_Y,
    rows,
    tableBottom,
    observation: observation ? { labelY, lines: observationLines, lineYs } : null,
    followersDelta: round2(followersDelta),
  };
}

export function termChargesFitMold(charges: TermCharges, layout?: TermChargesGeometry): boolean {
  return (layout ?? computeTermChargesMoldGeometry(charges)).fitMold;
}
