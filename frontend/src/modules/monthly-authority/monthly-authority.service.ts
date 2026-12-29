// B-LEG-M13-05 — prestação mensal para o órgão. O recorte, os quatro totais e a grade vêm do servidor; a tela só mostra.
import { apiBlobRequest, apiRequest } from "../../services/api/client";
import { downloadReportResponses, type ReportFile } from "../process-reports/process-reports.service";

export const MONTHLY_PATH = "/reports/monthly-authority-information";
export const MONTHLY_PAGE_SIZE = 50;

export type DateMode = "entry" | "exit" | "both";
export type MonthlyIdKey = "yardId" | "authorityUnitId" | "vehicleTypeId" | "branchId";
export type MonthlyFilters = {
  readonly month: string;
  readonly dateMode: DateMode;
  readonly origin?: string;
  readonly previousAgreement?: boolean;
  readonly limit: number;
  readonly offset: number;
} & { readonly [K in MonthlyIdKey]?: string };

/** Uma linha: chave da coluna → texto já formatado pelo servidor, ou `null`. */
export type MonthlyRow = Readonly<Record<string, string | null>>;
export type MonthlyReport = {
  readonly items: readonly MonthlyRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly totals: { readonly collected: number; readonly released: number; readonly inYard: number; readonly receivedAmount: string };
  readonly coverage: { readonly custodyPartial: boolean; readonly receiptsPartial: boolean; readonly pendingPairGroups: readonly string[] };
};

const ID_PARAMS: Readonly<Record<MonthlyIdKey, string>> = { branchId: "filial", yardId: "patio", authorityUnitId: "orgao", vehicleTypeId: "tipo" };
export const MONTHLY_ID_KEYS = Object.keys(ID_PARAMS) as readonly MonthlyIdKey[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONTH = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;

export function monthlyFiltersFromSearch(params: URLSearchParams, currentMonth: string): MonthlyFilters {
  const month = params.get("mes") ?? "";
  const mode = params.get("modo");
  const agreement = params.get("convenio");
  const origin = params.get("origem")?.trim();
  const ids: Partial<Record<MonthlyIdKey, string>> = {};
  for (const key of MONTHLY_ID_KEYS) { const value = params.get(ID_PARAMS[key]); if (value && UUID.test(value)) ids[key] = value; }
  const page = /^\d{1,5}$/.test(params.get("pagina") ?? "") ? Number(params.get("pagina")) : 1;
  return {
    month: MONTH.test(month) ? month : currentMonth,
    dateMode: mode === "entrada" ? "entry" : mode === "saida" ? "exit" : "both",
    ...ids,
    ...(origin ? { origin } : {}),
    ...(agreement === "sim" || agreement === "nao" ? { previousAgreement: agreement === "sim" } : {}),
    limit: MONTHLY_PAGE_SIZE,
    offset: (Math.min(Math.max(page, 1), 20_000) - 1) * MONTHLY_PAGE_SIZE,
  };
}

export function searchFromMonthlyFilters(filters: MonthlyFilters, currentMonth: string): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.month !== currentMonth) params.set("mes", filters.month);
  if (filters.dateMode !== "both") params.set("modo", filters.dateMode === "entry" ? "entrada" : "saida");
  for (const key of MONTHLY_ID_KEYS) { const value = filters[key]; if (value) params.set(ID_PARAMS[key], value); }
  if (filters.origin) params.set("origem", filters.origin);
  if (filters.previousAgreement !== undefined) params.set("convenio", filters.previousAgreement ? "sim" : "nao");
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

function query(filters: MonthlyFilters): URLSearchParams {
  const params = new URLSearchParams({ month: filters.month, dateMode: filters.dateMode });
  for (const key of MONTHLY_ID_KEYS) { const value = filters[key]; if (value) params.set(key, value); }
  if (filters.origin) params.set("origin", filters.origin);
  if (filters.previousAgreement !== undefined) params.set("transferredFromPreviousAgreement", String(filters.previousAgreement));
  return params;
}

export function buildMonthlyPath(filters: MonthlyFilters): string {
  const params = query(filters);
  params.set("limit", String(filters.limit));
  params.set("offset", String(filters.offset));
  return `${MONTHLY_PATH}?${params.toString()}`;
}

export function buildMonthlyExportPath(filters: MonthlyFilters): string {
  return `${MONTHLY_PATH}/export?${query(filters).toString()}`;
}

export type MonthlyApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export async function fetchMonthly(filters: MonthlyFilters, context?: MonthlyApiContext): Promise<MonthlyReport> {
  return adaptMonthly(await apiRequest<unknown>(buildMonthlyPath(filters), context));
}

export function downloadMonthly(filters: MonthlyFilters, wait?: (ms: number) => Promise<void>): Promise<ReportFile> {
  return downloadReportResponses(
    () => apiBlobRequest(buildMonthlyExportPath(filters)),
    (id) => apiBlobRequest(`${MONTHLY_PATH}/exports/${encodeURIComponent(id)}`),
    `prestacao-${filters.month}.xlsx`,
    wait,
  );
}

export function adaptMonthly(input: unknown): MonthlyReport {
  const raw = record(record(input)?.data);
  const totals = record(raw?.totals);
  const coverage = record(raw?.coverage);
  if (!raw || !totals || !Array.isArray(raw.items) || typeof totals.receivedAmount !== "string") throw outOfContract();
  return {
    items: raw.items.map((item) => {
      const row = record(item);
      if (!row) throw outOfContract();
      return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === "string" && value !== "" ? value : null]));
    }),
    total: count(raw.total), limit: count(raw.limit), offset: count(raw.offset),
    totals: { collected: count(totals.collected), released: count(totals.released), inYard: count(totals.inYard), receivedAmount: totals.receivedAmount },
    coverage: {
      custodyPartial: coverage?.custodyPartial === true,
      receiptsPartial: coverage?.receiptsPartial === true,
      pendingPairGroups: Array.isArray(coverage?.pendingPairGroups) ? coverage.pendingPairGroups.filter((item): item is string => typeof item === "string") : [],
    },
  };
}

export type ScopeOption = { readonly id: string; readonly name: string };
export type MonthlyScopes = { readonly branches: readonly ScopeOption[]; readonly yards: readonly ScopeOption[]; readonly authorities: readonly ScopeOption[]; readonly vehicleTypes: readonly ScopeOption[]; readonly origins: readonly ScopeOption[] };
export const NO_MONTHLY_SCOPES: MonthlyScopes = { branches: [], yards: [], authorities: [], vehicleTypes: [], origins: [] };

export function adaptMonthlyScopes(input: unknown): MonthlyScopes {
  const raw = record(record(input)?.data);
  const options = (list: unknown, skipKind?: string): ScopeOption[] => (Array.isArray(list) ? list : []).flatMap((item) => {
    const entry = record(item);
    const id = typeof entry?.id === "string" ? entry.id : "";
    const name = typeof entry?.label === "string" ? entry.label : "";
    return id && name && (!skipKind || entry?.kind !== skipKind) ? [{ id, name }] : [];
  });
  return { branches: options(raw?.branches, "UOP"), yards: options(raw?.yards), authorities: options(raw?.authorities), vehicleTypes: options(raw?.vehicleTypes), origins: options(raw?.origins) };
}

function outOfContract(): Error { return new Error("Resposta da prestação mensal fora do contrato."); }
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw outOfContract();
  return value;
}
function record(value: unknown): Record<string, unknown> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null; }
