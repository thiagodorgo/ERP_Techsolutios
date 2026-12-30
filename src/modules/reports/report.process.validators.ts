import { IMPOUND_STATUSES } from "../impound/impound.types.js";
import { normalizePlateKey } from "../portal-shared/portal-crypto.js";
import type {
  ProcessExportLayout,
  ProcessGroup,
  ProcessMovementDateType,
  ProcessMovementFilters,
  ProcessMovementQuery,
  ProcessReportSortDir,
  ProcessReportSortField,
  RemovalsFilters,
} from "./report.process.types.js";
import { parseExportFormat, parseJobId, parsePagination } from "./report.validators.js";
import { ReportError } from "./report.types.js";

export { parseExportFormat, parseJobId, parsePagination };

export const PROCESS_DATE_TYPES = new Set<ProcessMovementDateType>(["auto", "entry", "exit", "payment"]);
export const PROCESS_GROUPS = new Set<ProcessGroup>(["entered", "exited", "still_in_yard", "auction_exit"]);
export const PROCESS_SORT_FIELDS = new Set<ProcessReportSortField>(["entered_at", "released_at", "vehicle_plate", "status"]);
export const PROCESS_SORT_DIRS = new Set<ProcessReportSortDir>(["asc", "desc"]);
export const IN_YARD_ALIAS = "IN_YARD";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseProcessReportGroup(query: Record<string, unknown>): { group?: ProcessGroup; dateType?: ProcessMovementDateType } {
  const rawGroup = query.group;
  const rawDateType = query.date_type ?? query.dateType;
  const group = rawGroup === undefined || rawGroup === "" ? undefined : asGroup(rawGroup);
  const dateType = rawDateType === undefined || rawDateType === "" || rawDateType === null ? undefined : asDateType(rawDateType);
  if (group !== undefined && dateType !== undefined) invalid("group_date_type_conflict");
  return { group, dateType };
}

export function parseProcessReportFilters(query: Record<string, unknown>): ProcessMovementFilters {
  const { group, dateType } = parseProcessReportGroup(query);
  const from = parseDate(query.from, "from_invalid");
  const to = parseDate(query.to, "to_invalid");
  if ((from && !to) || (!from && to)) invalid("period_incomplete");
  if (from && to && from.getTime() > to.getTime()) invalid("period_invalid");
  if (group !== undefined && group !== "still_in_yard" && !from) invalid("period_incomplete");
  if (dateType === "exit" && !from) invalid("period_incomplete");
  const toExclusive = to ? new Date(to.getTime() + 86_400_000) : undefined;

  const status = parseStatus(query.status);
  const plate = parsePlate(query.plate);
  const branchId = optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid");
  const yardId = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid");
  const uopId = optionalUuid(query.uop_id ?? query.uopId, "uop_id_invalid");
  const profileId = optionalUuid(query.profile_id ?? query.profileId, "profile_id_invalid");
  const vehicleTypeId = optionalUuid(query.vehicle_type_id ?? query.vehicleTypeId, "vehicle_type_id_invalid");
  const supplierId = optionalUuid(query.supplier_id ?? query.supplierId, "supplier_id_invalid");
  const towDriverId = optionalUuid(query.tow_driver_id ?? query.towDriverId, "tow_driver_id_invalid");
  if (branchId !== undefined && yardId !== undefined) invalid("scope_filter_conflict");
  const origin = parseOrigin(query.origin);
  const sortBy = parseSortBy(query.sort_by ?? query.sortBy);
  const sortDir = parseSortDir(query.sort_dir ?? query.sortDir);
  const layout = parseLayout(query.layout);

  return {
    dateType: dateType ?? "auto",
    ...(group !== undefined ? { group } : {}),
    ...(from ? { from } : {}),
    ...(toExclusive ? { toExclusive } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(plate !== undefined ? { plate } : {}),
    ...(branchId !== undefined ? { branchId } : {}),
    ...(yardId !== undefined ? { yardId } : {}),
    ...(uopId !== undefined ? { uopId } : {}),
    ...(profileId !== undefined ? { profileId } : {}),
    ...(vehicleTypeId !== undefined ? { vehicleTypeId } : {}),
    ...(supplierId !== undefined ? { supplierId } : {}),
    ...(towDriverId !== undefined ? { towDriverId } : {}),
    ...(origin !== undefined ? { origin } : {}),
    sortBy,
    sortDir,
    ...(layout !== undefined ? { layout } : {}),
  };
}

export function parseRemovalsFilters(query: Record<string, unknown>): RemovalsFilters {
  if (query.status !== undefined && query.status !== "") invalid("status_invalid");
  if (query.group !== undefined && query.group !== "") invalid("group_invalid");
  if (query.plate !== undefined && query.plate !== "") invalid("plate_invalid");
  const dateType = asDateType(query.date_type ?? query.dateType ?? "auto");
  const from = parseDate(query.from, "from_invalid");
  const to = parseDate(query.to, "to_invalid");
  if ((from && !to) || (!from && to)) invalid("period_incomplete");
  if (from && to && from.getTime() > to.getTime()) invalid("period_invalid");
  if (dateType === "exit" && !from) invalid("period_incomplete");
  const removalsToExclusive = to ? new Date(to.getTime() + 86_400_000) : undefined;
  const branchId = optionalUuid(query.branch_id ?? query.branchId, "branch_id_invalid");
  const yardId = optionalUuid(query.yard_id ?? query.yardId, "yard_id_invalid");
  const uopId = optionalUuid(query.uop_id ?? query.uopId, "uop_id_invalid");
  const profileId = optionalUuid(query.profile_id ?? query.profileId, "profile_id_invalid");
  const vehicleTypeId = optionalUuid(query.vehicle_type_id ?? query.vehicleTypeId, "vehicle_type_id_invalid");
  if (branchId !== undefined && yardId !== undefined) invalid("scope_filter_conflict");
  const origin = parseOrigin(query.origin);

  return {
    dateType,
    ...(from ? { from } : {}),
    ...(removalsToExclusive ? { toExclusive: removalsToExclusive } : {}),
    ...(branchId !== undefined ? { branchId } : {}),
    ...(yardId !== undefined ? { yardId } : {}),
    ...(uopId !== undefined ? { uopId } : {}),
    ...(profileId !== undefined ? { profileId } : {}),
    ...(vehicleTypeId !== undefined ? { vehicleTypeId } : {}),
    ...(origin !== undefined ? { origin } : {}),
  };
}

export function movementQueryFrom(actor: { tenantId: string }, filters: ProcessMovementFilters, pagination: { limit: number; offset: number }): ProcessMovementQuery {
  return { tenantId: actor.tenantId, ...filters, ...pagination };
}

function asDateType(value: unknown): ProcessMovementDateType {
  if (typeof value !== "string" || !PROCESS_DATE_TYPES.has(value as ProcessMovementDateType)) invalid("date_type_invalid");
  return value as ProcessMovementDateType;
}

function asGroup(value: unknown): ProcessGroup {
  if (typeof value !== "string" || !PROCESS_GROUPS.has(value as ProcessGroup)) invalid("group_invalid");
  return value as ProcessGroup;
}

function parseStatus(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") invalid("status_invalid");
  const normalized = value.trim();
  if (normalized === IN_YARD_ALIAS) return normalized;
  if (!(IMPOUND_STATUSES as readonly string[]).includes(normalized)) invalid("status_invalid");
  return normalized;
}

function parsePlate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !value.trim()) invalid("plate_invalid");
  return normalizePlateKey(value);
}

function parseOrigin(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseLayout(value: unknown): ProcessExportLayout | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value !== "processes") invalid("layout_invalid");
  return "processes";
}

function parseSortBy(value: unknown): ProcessReportSortField {
  if (value === undefined) return "entered_at";
  if (typeof value !== "string" || !PROCESS_SORT_FIELDS.has(value as ProcessReportSortField)) invalid("sort_invalid");
  return value as ProcessReportSortField;
}

function parseSortDir(value: unknown): ProcessReportSortDir {
  if (value === undefined) return "desc";
  if (typeof value !== "string" || !PROCESS_SORT_DIRS.has(value as ProcessReportSortDir)) invalid("sort_invalid");
  return value as ProcessReportSortDir;
}

function parseDate(value: unknown, reason: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(reason);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid(reason);
  return parsed;
}

function optionalUuid(value: unknown, reason: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !UUID.test(value)) invalid(reason);
  return value;
}

function invalid(reason: string): never {
  throw new ReportError(400, "REPORT_INVALID_REQUEST", reason, "Os filtros do relatório são inválidos.");
}