import type { MonthlyCustodyWindow } from "./monthly-authority.custody.types.js";
import { ReportError } from "./report.types.js";
import { civilMonthRangeUtc } from "./report.validators.js";

export type MonthlyAuthorityFilters = {
  readonly month: string;
  readonly dateMode: "entry" | "exit" | "both";
  readonly yardId?: string;
  readonly authorityUnitId?: string;
  readonly vehicleTypeId?: string;
  readonly branchId?: string;
  readonly origin?: string;
  readonly transferredFromPreviousAgreement?: boolean;
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function invalid(reason: string): never {
  throw new ReportError(400, "REPORT_INVALID_FILTER", reason, "Filtro inválido para a prestação mensal.");
}

export function parseMonthlyAuthorityFilters(query: Record<string, unknown>): MonthlyAuthorityFilters {
  if (["tenantId", "tenant_id", "unitIds", "unit_ids"].some((key) => Object.hasOwn(query, key))) {
    invalid("scope_filter_forbidden");
  }
  const { month, origin, transferredFromPreviousAgreement: transfer } = query;
  if (typeof month !== "string" || !MONTH.test(month) || month < "1000-01") invalid("month_invalid");
  const dateMode = query.dateMode === undefined ? "both" : query.dateMode;
  if (dateMode !== "entry" && dateMode !== "exit" && dateMode !== "both") invalid("date_mode_invalid");
  if (origin !== undefined && (typeof origin !== "string" || origin.trim() === "")) invalid("origin_invalid");
  if (transfer !== undefined && transfer !== "true" && transfer !== "false") invalid("previous_agreement_invalid");

  const ids: Partial<Record<"yardId" | "authorityUnitId" | "vehicleTypeId" | "branchId", string>> = {};
  for (const key of ["yardId", "authorityUnitId", "vehicleTypeId", "branchId"] as const) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !UUID.test(value)) invalid(`${key}_invalid`);
    ids[key] = value.toLowerCase();
  }
  return {
    month, dateMode, ...ids,
    ...(typeof origin === "string" ? { origin: origin.trim() } : {}),
    ...(transfer === undefined ? {} : { transferredFromPreviousAgreement: transfer === "true" }),
  };
}

export function monthlyAuthorityWindow(
  filters: Pick<MonthlyAuthorityFilters, "month">,
  timeZone: string,
): MonthlyCustodyWindow {
  return civilMonthRangeUtc(filters.month, timeZone);
}
