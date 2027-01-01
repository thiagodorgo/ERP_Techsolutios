import { downloadCsv } from "../../../lib/csv";
import { neutralizeCsvFormula } from "../../work-orders/work-orders-export";
import type { InspectionReviewFilter, InspectionReviewRow } from "./inspection-review.types";

// B-LEG-M02-09 — lógica pura da tela (testável sem DOM): rótulos, filtro lembrado por usuário e exportação.

export const FILTER_LABEL: Readonly<Record<InspectionReviewFilter, string>> = {
  all: "Todos",
  without_entry_photos: "Nenhuma foto de entrada",
  inspection_incomplete: "Vistoria incompleta",
  without_removal_document: "Sem documento de remoção",
  complete: "Completos",
};

const FILTER_STORAGE_PREFIX = "techsol.conferencia-vistorias.filtro";

export function filterStorageKey(tenantId?: string | null, userId?: string | null): string | null {
  if (!tenantId || !userId) return null;
  return `${FILTER_STORAGE_PREFIX}.${tenantId}.${userId}`;
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRememberedFilter(key: string | null): InspectionReviewFilter {
  if (!key) return "all";
  try {
    const value = storage()?.getItem(key);
    return value && Object.hasOwn(FILTER_LABEL, value) ? (value as InspectionReviewFilter) : "all";
  } catch {
    return "all";
  }
}

export function rememberFilter(key: string | null, filter: InspectionReviewFilter): void {
  if (!key) return;
  try {
    const store = storage();
    if (!store) return;
    if (filter === "all") store.removeItem(key);
    else store.setItem(key, filter);
  } catch {
    // aba anônima ou cota cheia: a tela segue sem lembrar.
  }
}

export function vehicleLine(row: InspectionReviewRow): string {
  const plate = row.vehiclePlate ?? (row.vehicleUnidentified ? "Sem identificação" : "Sem placa");
  const model = [row.vehicleBrand, row.vehicleModel].filter(Boolean).join(" ");
  return model ? `${plate} · ${model}` : plate;
}

export function formatEntryDate(iso: string): string {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

export function completionPercent(complete: number, total: number): number {
  return total > 0 ? Math.round((complete / total) * 100) : 0;
}

export const INSPECTION_REVIEW_CSV_HEADER: readonly string[] = Object.freeze([
  "Placa",
  "Fabricante / modelo",
  "Tipo",
  "Pátio",
  "Situação",
  "Entrada",
  "Conjuntos de entrada com foto",
  "Conjuntos obrigatórios",
  "Fotos de entrada enviadas",
  "Fotos de saída enviadas",
  "Conjuntos que faltam",
  "Vistoria",
  "Documento de remoção",
]);

export function inspectionReviewCsvRows(rows: readonly InspectionReviewRow[]): string[][] {
  return rows.map((row) =>
    [
      row.vehiclePlate ?? "Sem placa",
      [row.vehicleBrand, row.vehicleModel].filter(Boolean).join(" ") || "—",
      row.vehicleTypeName ?? "—",
      row.yardName ?? "Sem pátio",
      row.statusLabel,
      formatEntryDate(row.enteredAt),
      String(row.entryPhotos.present),
      String(row.entryPhotos.required),
      String(row.entryPhotos.stored),
      String(row.exitPhotos.stored),
      row.entryPhotos.missingSets.map((set) => set.label).join(", ") || "Nenhum",
      row.inspectionStateLabel,
      row.hasRemovalDocument ? "Anexado" : "Falta",
    ].map(neutralizeCsvFormula),
  );
}

export function exportInspectionReviewCsv(rows: readonly InspectionReviewRow[]): void {
  downloadCsv("conferencia-de-vistorias.csv", [...INSPECTION_REVIEW_CSV_HEADER], inspectionReviewCsvRows(rows));
}
