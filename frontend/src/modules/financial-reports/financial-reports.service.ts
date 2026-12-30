// B-LEG-M13-01 (fatia 01c) — quatro relatórios de contas. Totais do recorte sempre vêm do servidor.
import { apiBlobRequest, apiRequest } from "../../services/api/client";
import { downloadReportResponses, fetchScopes, type ReportFile } from "../process-reports/process-reports.service";

export const FINANCIAL_REPORT_PATH = "/reports/financial-titles";
export const FINANCIAL_EXPORT_JOBS_PATH = "/reports/exports";
export const FINANCIAL_PAGE_SIZE = 50;
// FINANCIAL_TITLE_CURRENCIES limita os títulos financeiros a BRL no contrato v1.
export const FINANCIAL_REPORT_CURRENCY = "BRL";

export type FinancialView = "receivable_open" | "receivable_paid" | "payable_open" | "payable_paid";
export type OpenDateBasis = "due" | "issue";
export type IdFilterKey = "partyId" | "branchId" | "yardId" | "uopId" | "authorityId" | "accountId" | "documentTypeId" | "historyCategoryId" | "costCenterId" | "originCategoryId";

export type FinancialFilters = {
  readonly view: FinancialView;
  /** Só nas contas em aberto; nas quitadas a data é sempre a do pagamento. */
  readonly basis: OpenDateBasis;
  readonly from?: string;
  readonly to?: string;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
} & { readonly [K in IdFilterKey]?: string };

export type FinancialRow = {
  readonly id: string;
  readonly partyName: string | null;
  readonly document: string | null;
  readonly installment: string;
  readonly category: string | null;
  readonly description: string | null;
  readonly documentType: string | null;
  readonly history: string | null;
  readonly costCenter: string | null;
  readonly origin: string | null;
  readonly account: string | null;
  readonly amount: string;
  readonly paidAmount: string | null;
  readonly currency: string | null;
  readonly issueDate: string | null;
  readonly dueDate: string | null;
  readonly paymentDate: string | null;
};

export type FinancialReportCurrencyTotals = {
  readonly currency: string;
  readonly totalAmount: string;
  readonly totalPaidAmount: string;
};

export type FinancialReport = {
  readonly items: readonly FinancialRow[];
  readonly total: number;
  readonly totalAmount: string | null;
  readonly totalPaidAmount: string | null;
  readonly currency?: string | null;
  readonly totalsByCurrency?: readonly FinancialReportCurrencyTotals[];
  readonly pendingReviewCount: number;
  readonly limit: number;
  readonly offset: number;
};

export const VIEWS: readonly { readonly id: FinancialView; readonly label: string; readonly short: string; readonly paid: boolean }[] = [
  { id: "receivable_open", label: "Contas a receber", short: "A receber", paid: false },
  { id: "receivable_paid", label: "Contas recebidas", short: "Recebidas", paid: true },
  { id: "payable_open", label: "Contas a pagar", short: "A pagar", paid: false },
  { id: "payable_paid", label: "Contas pagas", short: "Pagas", paid: true },
];
export const isPaidView = (view: FinancialView): boolean => view === "receivable_paid" || view === "payable_paid";

export function financialReportTotal(report: FinancialReport, view: FinancialView): string | null {
  return isPaidView(view) ? report.totalPaidAmount : report.totalAmount;
}

const ID_PARAMS: Readonly<Record<IdFilterKey, readonly [string, string]>> = {
  partyId: ["pessoa", "party_id"], branchId: ["filial", "branch_id"], yardId: ["patio", "yard_id"], uopId: ["uop", "uop_id"], authorityId: ["delegacia", "authority_id"],
  accountId: ["conta", "account_id"], documentTypeId: ["tipo", "document_type_id"], historyCategoryId: ["historico", "history_category_id"], costCenterId: ["centro", "cost_center_id"],
  originCategoryId: ["origem", "origin_category_id"],
};
export const ID_KEYS = Object.keys(ID_PARAMS) as readonly IdFilterKey[];
const SLUGS: Readonly<Record<FinancialView, string>> = { receivable_open: "receber", receivable_paid: "recebidas", payable_open: "pagar", payable_paid: "pagas" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Os filtros vivem no endereço; valor que o servidor recusaria não entra. */
export function financialFiltersFromSearch(params: URLSearchParams): FinancialFilters {
  const slug = params.get("vista");
  const view = (Object.keys(SLUGS) as FinancialView[]).find((key) => SLUGS[key] === slug) ?? "receivable_open";
  const from = params.get("de") ?? "";
  const to = params.get("ate") ?? "";
  const period = DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : {};
  const search = params.get("busca")?.trim().slice(0, 120);
  const ids: Partial<Record<IdFilterKey, string>> = {};
  for (const key of ID_KEYS) {
    const value = params.get(ID_PARAMS[key][0]);
    if (value && UUID.test(value)) ids[key] = value;
  }
  const page = /^\d{1,5}$/.test(params.get("pagina") ?? "") ? Number(params.get("pagina")) : 1;
  return {
    view, basis: params.get("base") === "emissao" ? "issue" : "due", ...period, ...(search ? { search } : {}), ...ids,
    limit: FINANCIAL_PAGE_SIZE, offset: (Math.min(Math.max(page, 1), 20_000) - 1) * FINANCIAL_PAGE_SIZE,
  };
}

export function searchFromFinancialFilters(filters: FinancialFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.view !== "receivable_open") params.set("vista", SLUGS[filters.view]);
  if (filters.basis === "issue") params.set("base", "emissao");
  if (filters.from && filters.to) { params.set("de", filters.from); params.set("ate", filters.to); }
  if (filters.search) params.set("busca", filters.search);
  for (const key of ID_KEYS) { const value = filters[key]; if (value) params.set(ID_PARAMS[key][0], value); }
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

/** Um construtor só: a lista e o arquivo mandam os mesmos filtros. */
function query(filters: FinancialFilters): URLSearchParams {
  const params = new URLSearchParams({ view: filters.view });
  if (filters.from && filters.to) {
    params.set("date_type", isPaidView(filters.view) ? "payment" : filters.basis);
    params.set("from", filters.from);
    params.set("to", filters.to);
  }
  if (filters.search) params.set("search", filters.search);
  for (const key of ID_KEYS) { const value = filters[key]; if (value) params.set(ID_PARAMS[key][1], value); }
  return params;
}

export function buildFinancialPath(filters: FinancialFilters): string {
  const params = query(filters);
  params.set("limit", String(filters.limit));
  params.set("offset", String(filters.offset));
  return `${FINANCIAL_REPORT_PATH}?${params.toString()}`;
}

export function buildFinancialExportPath(filters: FinancialFilters, format: "csv" | "xlsx"): string {
  const params = query(filters);
  params.set("format", format);
  return `${FINANCIAL_REPORT_PATH}/export?${params.toString()}`;
}

export type FinancialApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export async function fetchFinancialReport(filters: FinancialFilters, context?: FinancialApiContext): Promise<FinancialReport> {
  return adaptFinancialReport(await apiRequest<unknown>(buildFinancialPath(filters), context));
}

export function downloadFinancial(filters: FinancialFilters, format: "csv" | "xlsx", wait?: (ms: number) => Promise<void>): Promise<ReportFile> {
  const name = `${SLUGS[filters.view]}.${format}`;
  return downloadReportResponses(
    () => apiBlobRequest(buildFinancialExportPath(filters, format)),
    (id) => apiBlobRequest(`${FINANCIAL_EXPORT_JOBS_PATH}/${encodeURIComponent(id)}`),
    name,
    wait,
  );
}

export type ScopeOption = { readonly id: string; readonly name: string };
export type FinancialScopes = { readonly branches: readonly ScopeOption[]; readonly yards: readonly ScopeOption[]; readonly uops: readonly ScopeOption[]; readonly authorities: readonly ScopeOption[] };
export const NO_FINANCIAL_SCOPES: FinancialScopes = { branches: [], yards: [], uops: [], authorities: [] };

/** Sem as listas, esses filtros não aparecem; a tela segue. */
export async function fetchFinancialScopes(): Promise<FinancialScopes> {
  try { return adaptFinancialScopes(await fetchScopes()); } catch { return NO_FINANCIAL_SCOPES; }
}

export function adaptFinancialScopes(input: unknown): FinancialScopes {
  const raw = record(record(input)?.data);
  const options = (list: unknown, skipKind?: string): ScopeOption[] => (Array.isArray(list) ? list : []).flatMap((item) => {
    const entry = record(item);
    const id = text(entry?.id);
    const name = text(entry?.label);
    return id && name && (!skipKind || entry?.kind !== skipKind) ? [{ id, name }] : [];
  });
  return { branches: options(raw?.branches, "UOP"), yards: options(raw?.yards), uops: options(raw?.uops), authorities: options(raw?.authorities) };
}

/** Resposta fora do contrato é erro: a tela nunca mostra lista que não fecha com o total. */
export function adaptFinancialReport(input: unknown): FinancialReport {
  const raw = record(record(input)?.data);
  if (!raw || !Array.isArray(raw.items)) throw outOfContract();
  const totalsByCurrency = raw.totalsByCurrency === undefined ? undefined : readCurrencyTotals(raw.totalsByCurrency);
  return {
    items: raw.items.map(adaptRow),
    total: count(raw.total),
    totalAmount: raw.totalAmount == null ? null : money(raw.totalAmount),
    totalPaidAmount: raw.totalPaidAmount == null ? null : money(raw.totalPaidAmount),
    ...(totalsByCurrency === undefined ? {} : { currency: text(raw.currency), totalsByCurrency }),
    pendingReviewCount: count(raw.pendingReviewCount),
    limit: count(raw.limit),
    offset: count(raw.offset),
  };
}

function readCurrencyTotals(input: unknown): readonly FinancialReportCurrencyTotals[] {
  if (!Array.isArray(input)) throw outOfContract();
  return input.map((raw) => {
    const group = record(raw);
    const currency = text(group?.currency);
    if (!group || !currency || !/^[A-Z]{3}$/.test(currency)) throw outOfContract();
    return { currency, totalAmount: money(group.totalAmount), totalPaidAmount: money(group.totalPaidAmount) };
  });
}

function adaptRow(input: unknown): FinancialRow {
  const raw = record(input);
  const id = text(raw?.id);
  if (!raw || !id) throw outOfContract();
  return {
    id,
    partyName: text(raw.partyName), document: text(raw.document), installment: text(raw.installment) ?? "",
    category: text(raw.category), description: text(raw.description), documentType: text(raw.documentType),
    history: text(raw.history), costCenter: text(raw.costCenter), origin: text(raw.origin), account: text(raw.account),
    amount: money(raw.amount), paidAmount: raw.paidAmount == null || raw.paidAmount === "" ? null : money(raw.paidAmount),
    currency: text(raw.currency), issueDate: text(raw.issueDate), dueDate: text(raw.dueDate), paymentDate: text(raw.paymentDate),
  };
}

function outOfContract(): Error { return new Error("Resposta do relatório fora do contrato."); }
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw outOfContract();
  return value;
}
function money(value: unknown): string {
  if (typeof value !== "string" || !/^-?\d+\.\d{2}$/.test(value)) throw outOfContract();
  return value;
}
function text(value: unknown): string | null { return typeof value === "string" && value.trim() !== "" ? value : null; }
function record(value: unknown): Record<string, unknown> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null; }
