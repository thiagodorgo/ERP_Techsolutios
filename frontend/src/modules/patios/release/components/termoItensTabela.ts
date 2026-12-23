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

const HELVETICA_WIDTHS: Readonly<Record<string, number>> = {
  " ": 278, "!": 278, '"': 355, "#": 556, "$": 556, "%": 889, "&": 667, "'": 191,
  "(": 333, ")": 333, "*": 389, "+": 584, ",": 278, "-": 333, ".": 278, "/": 278,
  "0": 556, "1": 556, "2": 556, "3": 556, "4": 556, "5": 556, "6": 556, "7": 556, "8": 556, "9": 556,
  ":": 278, ";": 278, "<": 584, "=": 584, ">": 584, "?": 556, "@": 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833,
  n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
};

const HELVETICA_BOLD_WIDTHS: Readonly<Record<string, number>> = {
  ...HELVETICA_WIDTHS,
  A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833,
  N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889,
  n: 611, o: 611, p: 611, q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500,
};

const ACCENT_BASE: Readonly<Record<string, string>> = {
  Á: "A", À: "A", Â: "A", Ã: "A", Ä: "A", á: "a", à: "a", â: "a", ã: "a", ä: "a",
  É: "E", È: "E", Ê: "E", Ë: "E", é: "e", è: "e", ê: "e", ë: "e",
  Í: "I", Ì: "I", Î: "I", Ï: "I", í: "i", ì: "i", î: "i", ï: "i",
  Ó: "O", Ò: "O", Ô: "O", Õ: "O", Ö: "O", ó: "o", ò: "o", ô: "o", õ: "o", ö: "o",
  Ú: "U", Ù: "U", Û: "U", Ü: "U", ú: "u", ù: "u", û: "u", ü: "u", Ç: "C", ç: "c",
};

function textWidth(text: string, fontSize: number, bold = false): number {
  const widths = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let units = 0;
  for (const raw of text) {
    const char = ACCENT_BASE[raw] ?? raw;
    units += widths[char] ?? 556;
  }
  return (units * fontSize) / 1000;
}

function splitLongToken(token: string, maxWidth: number, fontSize: number): string[] {
  if (!token) return [""];
  const lines: string[] = [];
  let line = "";
  for (const char of token) {
    if (line && textWidth(line + char, fontSize) > maxWidth) {
      lines.push(line);
      line = char;
    } else {
      line += char;
    }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

export function wrapText(value: string, maxWidth: number, fontSize?: number): string[] {
  const effectiveFontSize = fontSize ?? (maxWidth === OBSERVATION_WRAP_WIDTH_PT ? 8 : 7);
  const text = value.trim();
  if (!text) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, effectiveFontSize) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    const pieces = splitLongToken(word, maxWidth, effectiveFontSize);
    lines.push(...pieces.slice(0, -1));
    line = pieces.at(-1) ?? "";
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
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
