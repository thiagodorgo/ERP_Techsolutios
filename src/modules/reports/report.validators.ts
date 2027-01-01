import type { CashFlowProjectionFilters, FinancialReportFilters, FinancialReportView, ReportDateType, ReportExportFormat, StockOrder, StockRecorte, StockReportFilters } from "./report.types.js";
import { ReportError, STOCK_ORDERS } from "./report.types.js";
import type { NotificationEdictFilters, NotificationEdictStatus } from "./notification-edict.types.js";
import { NOTIFICATION_EDICT_STATUSES } from "./notification-edict.types.js";
import { PAYMENT_RECEIPT_METHODS, PAYMENT_RECEIPT_STATUSES, type PaymentReceiptFilters, type PaymentReceiptMethod, type PaymentReceiptStatus } from "./payment-receipts.types.js";

const VIEWS = new Set<FinancialReportView>(["receivable_open", "receivable_paid", "payable_open", "payable_paid"]);
const DATE_TYPES = new Set<ReportDateType>(["issue", "due", "payment"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Competência "YYYY-MM" (mês civil 01–12). Round-trip via Date.UTC descarta rolagem silenciosa do JS.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function parseFinancialResultFilters(query: Record<string, unknown>): import("./report.types.js").FinancialResultFilters {
  const keys = new Set(["competencia", "competence", "currency", "branch_id", "branchId", "yard_id", "yardId"]);
  if (Object.keys(query).some((key) => !keys.has(key))) invalid("unexpected_filter");
  for (const [canonical, alias] of [["competencia", "competence"], ["branch_id", "branchId"], ["yard_id", "yardId"]]) {
    if (query[canonical] !== undefined && query[alias] !== undefined && query[canonical] !== query[alias]) invalid("conflicting_filter");
  }
  const competence = query.competencia ?? query.competence;
  if (typeof competence !== "string" || !MONTH.test(competence) || competence < "1000-01") invalid("competence_invalid");
  const currency = query.currency ?? "BRL";
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) invalid("currency_invalid");
  return { competence, currency, ...optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid", "branchId"), ...optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId") };
}


export function parseCashFlowProjectionFilters(query: Record<string, unknown>): CashFlowProjectionFilters {
  const civil = (value: unknown, reason: string): string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1000-01-01") invalid(reason);
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid(reason);
    return value;
  };
  const from = civil(query.from, "from_invalid");
  const to = civil(query.to, "to_invalid");
  const duration = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  if (duration < 0 || duration / 86_400_000 + 1 > 366) invalid("period_invalid");
  const currency = query.currency ?? "BRL";
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) invalid("currency_invalid");
  return { from, to, currency, ...optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid", "branchId"), ...optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId") };
}

// B-LEG-M13-05c — período de EMISSÃO obrigatório (datas civis no fuso do pátio, até 366 dias) e filtros fechados.
const PAYMENT_RECEIPT_KEYS = new Set(["from", "to", "branch_id", "branchId", "yard_id", "yardId", "recipient_id", "method", "status", "search", "limit", "offset", "format"]);

export function parsePaymentReceiptFilters(query: Record<string, unknown>): PaymentReceiptFilters {
  if (Object.keys(query).some((key) => !PAYMENT_RECEIPT_KEYS.has(key))) invalid("unexpected_filter");
  const { from, to, branchId, yardId } = parseCashFlowProjectionFilters({
    from: query.from, to: query.to, branch_id: query.branch_id ?? query.branchId, yard_id: query.yard_id ?? query.yardId,
  });
  const rawSearch = optionalSearch(query.search);
  const search = rawSearch?.replace(/[\s-]/g, "").toUpperCase();
  if (search !== undefined && !/^[A-Z0-9]{1,10}$/.test(search)) invalid("search_invalid");
  const { recipient_id: recipientId, method, status } = query;
  if (recipientId !== undefined && (typeof recipientId !== "string" || !UUID.test(recipientId))) invalid("recipient_id_invalid");
  if (method !== undefined && !(PAYMENT_RECEIPT_METHODS as readonly unknown[]).includes(method)) invalid("method_invalid");
  if (status !== undefined && !(PAYMENT_RECEIPT_STATUSES as readonly unknown[]).includes(status)) invalid("status_invalid");
  return {
    from, to, ...(branchId ? { branchId } : {}), ...(yardId ? { yardId } : {}), ...(recipientId ? { recipientId: recipientId as string } : {}),
    ...(search ? { search } : {}),
    ...(method ? { method: method as PaymentReceiptMethod } : {}), ...(status ? { status: status as PaymentReceiptStatus } : {}),
  };
}

export function parseFinancialReportFilters(query: Record<string, unknown>): FinancialReportFilters {
  if (query.tenant_id !== undefined || query.tenantId !== undefined) invalid("tenant_filter_forbidden");
  const view = parseString(query.view, "view_required") as FinancialReportView;
  if (!VIEWS.has(view)) invalid("view_invalid");
  const paidView = view.endsWith("_paid");
  const dateType = (query.date_type ?? query.dateType ?? (paidView ? "payment" : "due")) as unknown;
  if (typeof dateType !== "string" || !DATE_TYPES.has(dateType as ReportDateType)) invalid("date_type_invalid");
  if ((paidView && dateType !== "payment") || (!paidView && dateType === "payment")) invalid("date_type_view_invalid");
  const from = parseDate(query.from, "from_invalid");
  const to = parseDate(query.to, "to_invalid");
  if ((from && !to) || (!from && to)) invalid("period_incomplete");
  if (from && to && from.getTime() > to.getTime()) invalid("period_invalid");
  const toExclusive = to ? new Date(to.getTime() + 86_400_000) : undefined;
  const branch = optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid", "branchId");
  const yard = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId");
  const team = optionalUuid(query.uop_id ?? query.team_id ?? query.teamId, "uop_id_invalid", "teamId");
  const authority = optionalUuid(query.authority_id ?? query.profile_id ?? query.authorityId, "authority_id_invalid", "authorityId");
  const party = optionalUuid(query.party_id ?? query.partyId, "party_id_invalid", "partyId");
  const documentType = optionalUuid(query.document_type_id ?? query.documentTypeId, "document_type_id_invalid", "documentTypeId");
  const historyCategory = optionalUuid(query.history_category_id ?? query.financial_category_id ?? query.historyCategoryId, "history_category_id_invalid", "historyCategoryId");
  const costCenter = optionalUuid(query.cost_center_id ?? query.costCenterId, "cost_center_id_invalid", "costCenterId");
  const originCategory = optionalUuid(query.origin_category_id ?? query.originCategoryId, "origin_category_id_invalid", "originCategoryId");
  const account = optionalUuid(query.account_id ?? query.accountId, "account_id_invalid", "accountId");
  const search = optionalSearch(query.search);
  return {
    view,
    dateType: dateType as ReportDateType,
    ...(from ? { from } : {}),
    ...(toExclusive ? { toExclusive } : {}),
    ...branch,
    ...yard,
    ...team,
    ...authority,
    ...party,
    ...documentType,
    ...historyCategory,
    ...costCenter,
    ...originCategory,
    ...account,
    ...(search ? { search } : {}),
  };
}

// B-LEG-M13-03 F1 — filtros do estoque em custódia (Emenda C747 F3): recorte visível
// estoque|fora_do_estoque (padrão estoque; desconhecido ⇒ 400) + veículo por tipo (UUID opcional).
const RECORTES = new Set<StockRecorte>(["estoque", "fora_do_estoque"]);

export function parseStockReportFilters(query: Record<string, unknown>): StockReportFilters {
  const recorte = query.recorte ?? "estoque";
  if (typeof recorte !== "string" || !RECORTES.has(recorte as StockRecorte)) invalid("recorte_invalid");
  const vehicleType = optionalUuid(query.vehicle_type_id ?? query.vehicleTypeId, "vehicle_type_id_invalid", "vehicleTypeId");
  // B-LEG-M13-03 F1b: filtros opcionais (dias, pátio, placa) e ordenação fechada (desconhecido ⇒ 400).
  const daysMin = optionalDays(query.days_min ?? query.daysMin, "days_min_invalid");
  const daysMax = optionalDays(query.days_max ?? query.daysMax, "days_max_invalid");
  if (daysMin !== undefined && daysMax !== undefined && daysMin > daysMax) invalid("days_range_invalid");
  const yard = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId");
  const plate = optionalPlate(query.plate);
  const order = query.order;
  if (order !== undefined && (typeof order !== "string" || !(STOCK_ORDERS as readonly string[]).includes(order))) invalid("order_invalid");
  return {
    recorte: recorte as StockRecorte,
    ...vehicleType,
    ...(daysMin !== undefined ? { daysMin } : {}),
    ...(daysMax !== undefined ? { daysMax } : {}),
    ...yard,
    ...(plate !== undefined ? { plate } : {}),
    ...(order !== undefined ? { order: order as StockOrder } : {}),
  };
}

function optionalDays(value: unknown, reason: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) invalid(reason);
  return parsed;
}

function optionalPlate(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") invalid("plate_invalid");
  const normalized = (value as string).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (normalized.length === 0 || normalized.length > 10) invalid("plate_invalid");
  return normalized;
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

// B-LEG-M13-05a — filtros do edital mensal. `month` é OBRIGATÓRIO (competência civil no fuso da org);
// `status` opcional e fechado (DUE/ISSUED/WAIVED/FAILED); branch/yard opcionais p/ console ERP (mutuamente
// exclusivos — a janela é UM contrato de escopo, não dois).
export function parseNotificationEdictFilters(query: Record<string, unknown>): NotificationEdictFilters {
  const month = parseString(query.month, "month_required");
  if (!MONTH.test(month) || month !== roundTripMonth(month)) invalid("month_invalid");
  const statusValue = query.status;
  let status: NotificationEdictStatus | undefined;
  if (statusValue !== undefined) {
    if (typeof statusValue !== "string" || !(NOTIFICATION_EDICT_STATUSES as readonly string[]).includes(statusValue)) invalid("status_invalid");
    status = statusValue as NotificationEdictStatus;
  }
  const branch = optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid", "branchId");
  const yard = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid", "yardId");
  if (branch.branchId && yard.yardId) invalid("scope_filter_conflict");
  return { month, ...(status ? { status } : {}), ...branch, ...yard };
}

// Janela do MÊS CIVIL "YYYY-MM" ancorada no fuso informado: [início local, início do mês seguinte),
// SEMIABERTA — equivale à competência do relatório financeiro (sem o fim-inclusivo .999, que perderia
// frações de Timestamptz(6) e vazaria o fim do mês). Pura e determinística: sem relógio, sem I/O.
export function civilMonthRangeUtc(month: string, timeZone: string): { from: Date; toExclusive: Date } {
  const [year, monthIndex] = month.split("-").map(Number);
  const nextYear = monthIndex === 12 ? year! + 1 : year!;
  const nextMonth = monthIndex === 12 ? 1 : monthIndex! + 1;
  return {
    from: zonedMidnightToUtc(year!, monthIndex!, 1, timeZone),
    toExclusive: zonedMidnightToUtc(nextYear, nextMonth, 1, timeZone),
  };
}

function roundTripMonth(month: string): string {
  const [year, monthIndex] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, monthIndex! - 1, 1)).toISOString().slice(0, 7);
}

type WallClock = { readonly year: number; readonly month: number; readonly day: number; readonly hour: number; readonly minute: number; readonly second: number };
const timeZoneFormatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: Date, timeZone: string): WallClock {
  let formatter = timeZoneFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    timeZoneFormatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(instant).map((part) => [part.type as string, part.value]));
  const value = (key: string): number => Number(parts.get(key) ?? "0");
  const hour = value("hour");
  return { year: value("year"), month: value("month"), day: value("day"), hour: hour === 24 ? 0 : hour, minute: value("minute"), second: value("second") };
}

function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) - instant.getTime();
}

// Meia-noite local → instante UTC, com offset convergido em 2 iterações (DST-safe — padrão do
// legacy-archive). Evita o deslocamento de ±1h perto de transições de horário de verão.
function zonedMidnightToUtc(year: number, month: number, day: number, timeZone: string): Date {
  const asUtc = Date.UTC(year, month - 1, day);
  let offset = timeZoneOffsetMs(new Date(asUtc), timeZone);
  let utc = asUtc - offset;
  offset = timeZoneOffsetMs(new Date(utc), timeZone);
  utc = asUtc - offset;
  return new Date(utc);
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

type UuidFilterKey = "branchId" | "yardId" | "vehicleTypeId" | "teamId" | "authorityId" | "partyId" | "documentTypeId" | "historyCategoryId" | "costCenterId" | "originCategoryId" | "accountId";

function optionalUuid(value: unknown, reason: string, key: UuidFilterKey): Partial<Record<UuidFilterKey, string>> {
  if (value === undefined) return {};
  if (typeof value !== "string" || !UUID.test(value)) invalid(reason);
  return { [key]: value } as Record<typeof key, string>;
}

function optionalSearch(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") invalid("search_invalid");
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > 120) invalid("search_invalid");
  return normalized;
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
