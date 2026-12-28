import { apiBlobRequest, apiRequest } from "../../services/api/client";
import { adaptProcessMovements, adaptRemovals } from "./process-reports.adapter";
import type { PeriodPreset, ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, RemovalFilters, RemovalsReport } from "./process-reports.types";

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
  // O arquivo leva o conjunto filtrado inteiro: a página da lista não vai para a exportação.
  query.delete("limit");
  query.delete("offset");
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

export type ReportScopeChoice = { readonly id: string; readonly label: string };
export type ReportScopeChoices = { readonly yards: readonly ReportScopeChoice[]; readonly authorities: readonly ReportScopeChoice[] };

/** Pátios e órgãos que o servidor libera para este usuário. Forma inesperada é falha, nunca "nenhum órgão". */
export async function fetchScopeChoices(): Promise<ReportScopeChoices> {
  const envelope = await fetchScopes() as { readonly data?: { readonly yards?: unknown; readonly authorities?: unknown } } | null;
  const read = (value: unknown) => {
    if (!Array.isArray(value)) throw new Error("invalid_report_scopes_response");
    return value.map((item: { readonly id?: unknown; readonly label?: unknown } | null) => {
      if (typeof item?.id !== "string" || typeof item.label !== "string") throw new Error("invalid_report_scopes_response");
      return { id: item.id, label: item.label };
    });
  };
  return { yards: read(envelope?.data?.yards), authorities: read(envelope?.data?.authorities) };
}

/** A rota de exportação responde 202 `{ data: { status: "queued", export_job_id } }` quando o arquivo vai para a fila. */
export function readExportJobId(input: unknown): string | null {
  const envelope = input !== null && typeof input === "object" ? input as Record<string, unknown> : null;
  const data = envelope?.data !== null && typeof envelope?.data === "object" ? envelope.data as Record<string, unknown> : envelope;
  const id = data?.export_job_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export type ReportFile = { readonly blob: Blob; readonly fileName: string };

/**
 * Exportar pelo servidor (`…/export?format=csv|xlsx` com os mesmos filtros da lista). 200 traz o arquivo; 202 põe na fila e a
 * tela consulta `…/exports/<id>` a cada 3 s, no máximo 20 vezes (U3). A planilha nunca é montada no cliente.
 */
export function downloadExport(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters, format: "csv" | "xlsx", wait: (ms: number) => Promise<void> = sleep): Promise<ReportFile> {
  const fallbackName = `${report === "movements" ? "entradas-e-saidas" : "remocoes-e-guarda"}.${format}`;
  return downloadReportFile(buildExportPath(report, filters, format), (jobId) => buildExportJobPath(report, jobId), fallbackName, wait);
}

/** O caminho de arquivo de qualquer relatório do servidor: baixa na hora ou acompanha a fila até o arquivo ficar pronto. */
export async function downloadReportFile(path: string, jobPath: (jobId: string) => string, fallbackName: string, wait: (ms: number) => Promise<void> = sleep): Promise<ReportFile> {
  let response = await apiBlobRequest(path);
  if (!response.contentType?.includes("application/json")) return { blob: response.blob, fileName: response.fileName ?? fallbackName };
  const jobId = readExportJobId(JSON.parse(await response.blob.text()));
  if (!jobId) throw new Error("O servidor não devolveu o arquivo nem a fila de preparo.");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await wait(3000);
    response = await apiBlobRequest(jobPath(jobId));
    if (!response.contentType?.includes("application/json")) return { blob: response.blob, fileName: response.fileName ?? fallbackName };
  }
  throw new Error("O arquivo ainda está sendo preparado; tente de novo em instantes.");
}

/** Entrega o arquivo ao navegador. Sem DOM (testes), não faz nada. */
export function saveReportFile(file: ReportFile): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(file.blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export const PRINT_PAGE_LIMIT = 200;
export const PRINT_MAX_ROWS = 2000;

/**
 * Impressão do conjunto filtrado inteiro (U3): busca as páginas com `limit=200` até `pagination.total`, no máximo 2.000
 * linhas. Para quando o servidor devolve página vazia (o total mudou no meio), sem laço infinito.
 */
export async function collectReportPages<T>(load: (offset: number, limit: number) => Promise<{ readonly items: readonly T[]; readonly total: number }>): Promise<T[]> {
  const rows: T[] = [];
  let total = Number.POSITIVE_INFINITY;
  while (rows.length < Math.min(total, PRINT_MAX_ROWS)) {
    const page = await load(rows.length, PRINT_PAGE_LIMIT);
    total = page.total;
    if (page.items.length === 0) break;
    rows.push(...page.items);
  }
  return rows.slice(0, PRINT_MAX_ROWS);
}

export function fetchAllProcessMovements(filters: ProcessMovementFilters): Promise<ProcessReportRow[]> {
  return collectReportPages(async (offset, limit) => { const page = await fetchProcessMovements({ ...filters, offset, limit }); return { items: page.items, total: page.pagination.total }; });
}

export function fetchAllRemovals(filters: RemovalFilters): Promise<ProcessReportRow[]> {
  return collectReportPages(async (offset, limit) => { const page = await fetchRemovals({ ...filters, offset, limit }); return { items: page.items, total: page.pagination.total }; });
}

/** Dia civil local `YYYY-MM-DD`. */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Intervalo de cada atalho do cabeçalho (referência A): últimos 30 dias, últimos 7 dias, este mês, mês passado. */
export function periodRange(preset: Exclude<PeriodPreset, "custom"> | string, today: string): { from: string; to: string } {
  const [year, month] = today.split("-").map(Number);
  if (preset === "7d") return { from: shiftDays(today, -6), to: today };
  if (preset === "month") return { from: `${year}-${pad(month)}-01`, to: today };
  if (preset === "lastMonth") {
    const lastYear = month === 1 ? year - 1 : year;
    const last = month === 1 ? 12 : month - 1;
    return { from: `${lastYear}-${pad(last)}-01`, to: shiftDays(`${year}-${pad(month)}-01`, -1) };
  }
  return { from: shiftDays(today, -29), to: today };
}

function shiftDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function pad(value: number): string { return String(value).padStart(2, "0"); }
function sleep(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
