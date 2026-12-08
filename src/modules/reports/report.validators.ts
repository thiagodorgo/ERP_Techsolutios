import type { FinancialReportFilters, FinancialReportView, ReportDateType, ReportExportFormat, StockRecorte, StockReportFilters } from "./report.types.js";
import { ReportError } from "./report.types.js";

const VIEWS = new Set<FinancialReportView>(["receivable_open", "receivable_paid", "payable_open", "payable_paid"]);
const DATE_TYPES = new Set<ReportDateType>(["issue", "due", "payment"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseFinancialReportFilters(query: Record<string, unknown>): FinancialReportFilters {
  const view = parseString(query.view, "view_required") as FinancialReportView;
  if (!VIEWS.has(view)) invalid("view_invalid");
  const dateType = (query.date_type ?? query.dateType ?? "due") as unknown;
  if (typeof dateType !== "string" || !DATE_TYPES.has(dateType as ReportDateType)) invalid("date_type_invalid");
  const from = parseDate(query.from, "from_invalid");
  const to = parseDate(query.to, "to_invalid");
  if ((from && !to) || (!from && to)) invalid("period_incomplete");
  if (from && to && from.getTime() > to.getTime()) invalid("period_invalid");
  const toExclusive = to ? new Date(to.getTime() + 86_400_000) : undefined;
  const branch = optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid", "branchId");
  const yard = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId");
  if (branch.branchId && yard.yardId) invalid("scope_filter_conflict");
  return {
    view,
    dateType: dateType as ReportDateType,
    ...(from ? { from } : {}),
    ...(toExclusive ? { toExclusive } : {}),
    ...branch,
    ...yard,
  };
}

// B-LEG-M13-03 F1 — filtros do estoque em custódia (Emenda C747 F3): recorte visível
// estoque|fora_do_estoque (padrão estoque; desconhecido ⇒ 400) + veículo por tipo (UUID opcional).
const RECORTES = new Set<StockRecorte>(["estoque", "fora_do_estoque"]);

export function parseStockReportFilters(query: Record<string, unknown>): StockReportFilters {
  const recorte = query.recorte ?? "estoque";
  if (typeof recorte !== "string" || !RECORTES.has(recorte as StockRecorte)) invalid("recorte_invalid");
  const vehicleType = optionalUuid(query.vehicle_type_id ?? query.vehicleTypeId, "vehicle_type_id_invalid", "vehicleTypeId");
  return { recorte: recorte as StockRecorte, ...vehicleType };
}

export function parsePagination(query: Record<string, unknown>): { limit: number; offset: number } {
  return { limit: integer(query.limit, 50, 1, 200, "limit_invalid"), offset: integer(query.offset, 0, 0, 1_000_000, "offset_invalid") };
}

export function parseExportFormat(value: unknown): ReportExportFormat {
  const format = value ?? "csv";
  if (format !== "csv" && format !== "xlsx") invalid("format_invalid");
  return format;
}

export function parseJobId(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) invalid("export_job_id_invalid");
  return value;
}

function parseString(value: unknown, reason: string): string {
  if (typeof value !== "string" || !value.trim()) invalid(reason);
  return value.trim();
}

function parseDate(value: unknown, reason: string): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(reason);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid(reason);
  return parsed;
}

function optionalUuid(value: unknown, reason: string, key: "branchId" | "yardId" | "vehicleTypeId"): Partial<Record<"branchId" | "yardId" | "vehicleTypeId", string>> {
  if (value === undefined) return {};
  if (typeof value !== "string" || !UUID.test(value)) invalid(reason);
  return { [key]: value } as Record<typeof key, string>;
}

function integer(value: unknown, fallback: number, min: number, max: number, reason: string): number {
  if (value === undefined) return fallback;
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) invalid(reason);
  return parsed;
}

function invalid(reason: string): never {
  throw new ReportError(400, "REPORT_INVALID_REQUEST", reason, "Os filtros do relatório são inválidos.");
}
