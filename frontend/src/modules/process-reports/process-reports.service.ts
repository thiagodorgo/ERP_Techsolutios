import { apiBlobRequest, apiRequest } from "../../services/api/client";
import { adaptProcessMovements, adaptRemovals } from "./process-reports.adapter";
import type { ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, RemovalFilters, RemovalsReport } from "./process-reports.types";

export const PROCESS_REPORT_API = { movements: "/reports/process-movements", removals: "/reports/removals", scopes: "/reports/scopes" } as const;

export function buildProcessMovementsPath(filters: ProcessMovementFilters): string {
  return `${PROCESS_REPORT_API.movements}?${buildQuery(filters, true).toString()}`;
}

export function buildRemovalsPath(filters: RemovalFilters): string {
  return `${PROCESS_REPORT_API.removals}?${buildQuery(filters, false).toString()}`;
}

function buildQuery(filters: ProcessMovementFilters | RemovalFilters, movements: boolean): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  const movement = movements ? filters as ProcessMovementFilters : null;
  if (filters.dateType && !movement?.group) query.set("date_type", filters.dateType);
  if (movement?.group) query.set("group", movement.group);
  if (movement?.status) query.set("status", movement.status);
  if (movement?.plate) query.set("plate", movement.plate);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.uopId) query.set("uop_id", filters.uopId);
  if (filters.profileId) query.set("profile_id", filters.profileId);
  if (filters.vehicleTypeId) query.set("vehicle_type_id", filters.vehicleTypeId);
  if (filters.origin) query.set("origin", filters.origin);
  if (filters.sortBy) query.set("sort_by", filters.sortBy);
  if (filters.sortDir) query.set("sort_dir", filters.sortDir);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return query;
}

export function buildExportPath(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters, format: "csv" | "xlsx"): string {
  const query = buildQuery(filters, report === "movements");
  query.set("format", format);
  return `${PROCESS_REPORT_API[report]}/export?${query.toString()}`;
}

export function buildExportJobPath(report: ProcessReportKind, id: string): string {
  return `${PROCESS_REPORT_API[report]}/exports/${encodeURIComponent(id)}`;
}

export function canExportProcessReport(permissions: readonly string[]): boolean {
  return permissions.includes("reports:export");
}

export async function fetchProcessMovements(filters: ProcessMovementFilters): Promise<ProcessMovementsReport> {
  return adaptProcessMovements(await apiRequest<unknown>(buildProcessMovementsPath(filters)));
}

export async function fetchRemovals(filters: RemovalFilters): Promise<RemovalsReport> {
  return adaptRemovals(await apiRequest<unknown>(buildRemovalsPath(filters)));
}

export function fetchScopes(): Promise<unknown> { return apiRequest(PROCESS_REPORT_API.scopes); }

export async function downloadExport(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters, format: "csv" | "xlsx"): Promise<Blob> {
  let response = await apiBlobRequest(buildExportPath(report, filters, format));
  if (!response.contentType?.includes("application/json")) return response.blob;
  const queued = JSON.parse(await response.blob.text()) as { export_job_id?: string };
  if (!queued.export_job_id) throw new Error("Exportação sem identificador.");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    response = await apiBlobRequest(buildExportJobPath(report, queued.export_job_id));
    if (!response.contentType?.includes("application/json")) return response.blob;
  }
  throw new Error("O arquivo ainda está sendo preparado; tente de novo em instantes.");
}
