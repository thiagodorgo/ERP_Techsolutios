import { apiBlobRequest, apiRequest } from "../../services/api/client";
import type { ReportFile } from "../process-reports/process-reports.service";
import { normalizePlate } from "../stock-custody/stock-custody.service";
import { EDICT_FIELDS, type EdictField, type EdictFilter, type EdictItem, type EdictPreview, type EdictView } from "./notificationEdict.types";

const EDICT_API_PATH = "/reports/notification-edicts/monthly";

export type EdictApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export function buildEdictPreviewPath(month: string): string {
  return `${EDICT_API_PATH}?month=${encodeURIComponent(month)}`;
}

export function buildEdictPdfPath(month: string, conferenceMark: string): string {
  return `${EDICT_API_PATH}/pdf?month=${encodeURIComponent(month)}&conference_mark=${encodeURIComponent(conferenceMark)}`;
}

export async function fetchNotificationEdictPreview(month: string, context?: EdictApiContext): Promise<EdictPreview> {
  return adaptNotificationEdictPreview(await apiRequest<unknown>(buildEdictPreviewPath(month), context), month);
}

/** O arquivo é o do servidor: a tela nunca monta o edital. */
export async function downloadNotificationEdictPdf(month: string, conferenceMark: string, context?: EdictApiContext): Promise<ReportFile> {
  const response = await apiBlobRequest(buildEdictPdfPath(month, conferenceMark), context);
  if (!response.contentType?.includes("application/pdf")) throw new Error("O servidor não devolveu o PDF do edital.");
  return { blob: response.blob, fileName: response.fileName ?? `edital-${month}.pdf` };
}

/**
 * Leitura fechada: o edital notifica pessoas, então linha que a tela não entende é erro à vista, nunca linha que some.
 */
export function adaptNotificationEdictPreview(input: unknown, month: string): EdictPreview {
  const data = record(record(input).data);
  const items = Array.isArray(data.items) ? data.items.map(adaptItem) : fail();
  const totalRecords = count(data.totalRecords);
  const incompleteRows = count(data.incompleteRows);
  const { hasIncompleteRequiredFields, conferenceMark } = data;
  if (typeof conferenceMark !== "string" || !/^[0-9a-f]{64}$/.test(conferenceMark)) return fail();
  if (typeof hasIncompleteRequiredFields !== "boolean" || data.month !== month) return fail();
  if (items.length !== totalRecords || items.filter((item) => item.missingFields.length > 0).length !== incompleteRows) return fail();
  if (hasIncompleteRequiredFields !== incompleteRows > 0) return fail();
  return { month, items, totalRecords, incompleteRows, hasIncompleteRequiredFields, previousMonthTotal: count(data.previousMonthTotal), conferenceMark };
}

function adaptItem(input: unknown, index: number): EdictItem {
  const row = record(input);
  const values = Object.fromEntries(EDICT_FIELDS.map(({ key }) => [key, textOrNull(row[key])])) as Record<EdictField, string | null>;
  const missingFields = Array.isArray(row.missingFields) ? row.missingFields.map(missingField) : fail();
  return { ...values, position: index + 1, missingFields };
}

function missingField(name: unknown): EdictField {
  return EDICT_FIELDS.find(({ key }) => key === (name === "chassi" ? "chassis" : name))?.key ?? fail();
}

function textOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value.trim() || null : fail();
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fail();
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail();
}

function fail(): never {
  throw new Error("A resposta do edital veio fora do combinado.");
}

export function filterEdictItems(items: readonly EdictItem[], { view, plate }: EdictFilter): readonly EdictItem[] {
  const wanted = normalizePlate(plate);
  return items.filter((item) => {
    if (wanted && !normalizePlate(item.plate ?? "").includes(wanted)) return false;
    if (view === "all") return true;
    if (view === "complete") return item.missingFields.length === 0;
    if (view === "incomplete") return item.missingFields.length > 0;
    return item.missingFields.some((field) => view === `missing:${field}`);
  });
}

/** Quantos veículos estão sem cada dado, na ordem das colunas do edital. */
export function missingFieldTotals(items: readonly EdictItem[]): readonly { readonly field: EdictField; readonly count: number }[] {
  return EDICT_FIELDS
    .map(({ key }) => ({ field: key, count: items.filter((item) => item.missingFields.includes(key)).length }))
    .filter((entry) => entry.count > 0);
}

export function viewFromSearch(value: string | null): EdictView {
  const views: readonly EdictView[] = ["complete", "incomplete", ...EDICT_FIELDS.map(({ key }) => `missing:${key}` as const)];
  return views.find((view) => view === value) ?? "all";
}

export function monthFromSearch(value: string | null, fallback: string): string {
  return value !== null && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) ? value : fallback;
}

export function currentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function previousMonth(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, "0")}`;
}

export const MONTH_NAMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"] as const;

/** "novembro de 2026" */
export function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5)) - 1]} de ${month.slice(0, 4)}`;
}
