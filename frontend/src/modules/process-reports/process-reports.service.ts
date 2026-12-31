import { apiBlobRequest, apiRequest } from "../../services/api/client";
import { STATUS_OPTIONS } from "../patios/processes/processes.adapter";
import { adaptProcessMovements, adaptRemovals, adaptRemovalScopes, adaptReportScopes } from "./process-reports.adapter";
import type { PeriodPreset, ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, RemovalFilters, RemovalScopeLists, RemovalsReport, ReportPlace, ReportScopes, VehicleTypeSummary } from "./process-reports.types";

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
  if (movement?.supplierId) query.set("supplier_id", movement.supplierId);
  if (movement?.towDriverId) query.set("tow_driver_id", movement.towDriverId);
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

export function buildExportPath(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters, format: "csv" | "xlsx", layout?: "processes"): string {
  const query = buildQuery(filters, report === "movements");
  // O arquivo leva o conjunto filtrado inteiro: a página da lista não vai para a exportação.
  query.delete("limit");
  query.delete("offset");
  query.set("format", format);
  if (layout && report === "movements") query.set("layout", layout);
  return `${PROCESS_REPORT_API[report]}/export?${query.toString()}`;
}

export function buildExportJobPath(report: ProcessReportKind, id: string): string {
  return `${PROCESS_REPORT_API[report]}/exports/${encodeURIComponent(id)}`;
}

export function canExportProcessReport(permissions: readonly string[]): boolean {
  return permissions.includes("reports:export");
}

/** Tirar Entradas e saídas da tela, em arquivo ou em papel: as DUAS chaves que a rota de exportação cobra. */
export function canOutputMovements(permissions: readonly string[]): boolean {
  return permissions.includes("reports:read") && canExportProcessReport(permissions);
}

/** A Planilha de Processos traz lacre, chassi e fotos: o servidor cobra também a leitura de Processos. */
export function canExportProcessSheet(permissions: readonly string[]): boolean {
  return canOutputMovements(permissions) && permissions.includes("impound:read");
}

export async function fetchProcessMovements(filters: ProcessMovementFilters): Promise<ProcessMovementsReport> {
  return adaptProcessMovements(await apiRequest<unknown>(buildProcessMovementsPath(filters)));
}

export async function fetchRemovals(filters: RemovalFilters): Promise<RemovalsReport> {
  return adaptRemovals(await apiRequest<unknown>(buildRemovalsPath(filters)));
}

/** Resposta crua: cada tela lê dela as listas que usa. */
export function fetchScopes(): Promise<unknown> { return apiRequest(PROCESS_REPORT_API.scopes); }

export async function fetchReportScopes(): Promise<ReportScopes> { return adaptReportScopes(await fetchScopes()); }

export async function fetchRemovalScopes(): Promise<RemovalScopeLists> { return adaptRemovalScopes(await fetchScopes()); }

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
export function downloadExport(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters, format: "csv" | "xlsx", wait: (ms: number) => Promise<void> = sleep, layout?: "processes"): Promise<ReportFile> {
  const fallbackName = `${layout ? "processos" : report === "movements" ? "entradas-e-saidas" : "remocoes-e-guarda"}.${format}`;
  return downloadReportFile(buildExportPath(report, filters, format, layout), (jobId) => buildExportJobPath(report, jobId), fallbackName, wait);
}

/** O caminho de arquivo de qualquer relatório do servidor: baixa na hora ou acompanha a fila até o arquivo ficar pronto. */
export async function downloadReportFile(path: string, jobPath: (jobId: string) => string, fallbackName: string, wait: (ms: number) => Promise<void> = sleep): Promise<ReportFile> {
  return downloadReportResponses(() => apiBlobRequest(path), (jobId) => apiBlobRequest(jobPath(jobId)), fallbackName, wait);
}

export async function downloadReportResponses(
  requestExport: () => ReturnType<typeof apiBlobRequest>,
  requestJob: (jobId: string) => ReturnType<typeof apiBlobRequest>,
  fallbackName: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<ReportFile> {
  let response = await requestExport();
  if (!response.contentType?.includes("application/json")) return { blob: response.blob, fileName: response.fileName ?? fallbackName };
  const jobId = readExportJobId(JSON.parse(await response.blob.text()));
  if (!jobId) throw new Error("O servidor não devolveu o arquivo nem a fila de preparo.");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await wait(3000);
    response = await requestJob(jobId);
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

/** O que vai para o papel: linhas e totais da MESMA leitura. Se o conjunto mudou entre as páginas, nada é impresso. */
export type ReportPrintSnapshot = { readonly rows: readonly ProcessReportRow[]; readonly byVehicleType: readonly VehicleTypeSummary[]; readonly totalVehicles: number };

async function collectSnapshot(load: (offset: number, limit: number) => Promise<{ readonly items: readonly ProcessReportRow[]; readonly pagination: { readonly total: number }; readonly totalVehicles: number; readonly byVehicleType?: readonly VehicleTypeSummary[] }>): Promise<ReportPrintSnapshot> {
  let first: Awaited<ReturnType<typeof load>> | null = null;
  const rows = await collectReportPages(async (offset, limit) => {
    const page = await load(offset, limit);
    first ??= page;
    if (page.pagination.total !== first.pagination.total || page.totalVehicles !== first.totalVehicles) throw new Error("Os dados mudaram enquanto o relatório era preparado. Imprima de novo.");
    return { items: page.items, total: page.pagination.total };
  });
  const totals = first as Awaited<ReturnType<typeof load>> | null;
  return { rows, byVehicleType: totals?.byVehicleType ?? [], totalVehicles: totals?.totalVehicles ?? 0 };
}

export function fetchAllProcessMovements(filters: ProcessMovementFilters): Promise<ReportPrintSnapshot> {
  return collectSnapshot((offset, limit) => fetchProcessMovements({ ...filters, offset, limit }));
}

export function fetchAllRemovals(filters: RemovalFilters): Promise<ReportPrintSnapshot> {
  return collectSnapshot((offset, limit) => fetchRemovals({ ...filters, offset, limit }));
}

const LINK_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LINK_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Filtros que chegam no endereço, com os nomes da lista de Processos (`patio`, `setor`, `uop`, `prestador`, `guincheiro`, `tipo`,
 * `situacao`, `periodo_de`, `periodo_ate`). Valor fora do formato é ignorado; setor e pátio juntos o servidor recusa, fica o pátio.
 */
export function movementFiltersFromSearch(params: URLSearchParams): { place: ReportPlace; vehicleTypeId: string | null; range: { from: string; to: string } | null } {
  const id = (name: string) => (LINK_UUID.test(params.get(name) ?? "") ? params.get(name)! : undefined);
  const day = (name: string) => (LINK_DAY.test(params.get(name) ?? "") ? params.get(name)! : null);
  const yardId = id("patio");
  const status = params.get("situacao") ?? "";
  const from = day("periodo_de");
  const to = day("periodo_ate");
  return {
    place: { yardId, branchId: yardId ? undefined : id("setor"), uopId: id("uop"), supplierId: id("prestador"), towDriverId: id("guincheiro"), status: STATUS_OPTIONS.some((option) => option.value === status) ? status : undefined },
    vehicleTypeId: id("tipo") ?? null,
    range: from && to && from <= to ? { from, to } : null,
  };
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
