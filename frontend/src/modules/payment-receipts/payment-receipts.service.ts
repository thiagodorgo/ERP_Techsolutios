import { ApiError, apiBlobRequest, apiRequest } from "../../services/api/client";
import { downloadReportResponses, periodRange, type ReportFile } from "../process-reports/process-reports.service";
import { adaptReceiptReport } from "./payment-receipts.adapter";
import { RECEIPT_METHODS, type ReceiptFilters, type ReceiptMethod, type ReceiptReport, type ReceiptStatus } from "./payment-receipts.types";

export const RECEIPTS_API_PATH = "/reports/payment-receipts";
export const RECEIPTS_PAGE_SIZE = 50;
/** O servidor aceita até 366 dias, contando o primeiro e o último. */
export const MAX_PERIOD_DAYS = 366;

type ApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

/** Um construtor só: a lista e o arquivo mandam os mesmos filtros. */
function filterQuery(filters: ReceiptFilters): URLSearchParams {
  const query = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.status) query.set("status", filters.status);
  if (filters.method) query.set("method", filters.method);
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  if (filters.recipientId) query.set("recipient_id", filters.recipientId);
  if (filters.search) query.set("search", filters.search);
  return query;
}

export function buildReceiptsPath(filters: ReceiptFilters): string {
  const query = filterQuery(filters);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `${RECEIPTS_API_PATH}?${query.toString()}`;
}

export function buildReceiptsExportPath(filters: ReceiptFilters, format: "csv" | "xlsx"): string {
  const query = filterQuery(filters);
  query.set("format", format);
  return `${RECEIPTS_API_PATH}/export?${query.toString()}`;
}

export async function fetchReceipts(filters: ReceiptFilters, context?: ApiContext): Promise<ReceiptReport> {
  return adaptReceiptReport(await apiRequest<unknown>(buildReceiptsPath(filters), context));
}

export function downloadReceipts(filters: ReceiptFilters, format: "csv" | "xlsx", wait?: (ms: number) => Promise<void>): Promise<ReportFile> {
  return downloadReportResponses(
    () => apiBlobRequest(buildReceiptsExportPath(filters, format)),
    (jobId) => apiBlobRequest(`${RECEIPTS_API_PATH}/exports/${encodeURIComponent(jobId)}`),
    `recebimentos.${format}`,
    wait,
  );
}

/**
 * Cada grupo de blocos que filtra mostra todas as opções: sai da consulta só o filtro que ele mesmo liga. Os outros filtros
 * continuam, para o número do bloco ser o mesmo da lista depois do clique.
 */
export function withoutStatus(filters: ReceiptFilters): ReceiptFilters {
  return filters.status ? { ...filters, status: undefined, limit: 1, offset: 0 } : filters;
}
export function withoutMethod(filters: ReceiptFilters): ReceiptFilters {
  return filters.method ? { ...filters, method: undefined, limit: 1, offset: 0 } : filters;
}

export function refusalMessageFor(cause: unknown): string | null {
  if (!(cause instanceof ApiError)) return null;
  if (cause.reason === "mixed_currency") return "Os valores deste período estão em mais de uma moeda e não podem ser somados. Escolha um pátio ou um período menor.";
  if (cause.reason === "period_invalid") return `Escolha um período de até ${MAX_PERIOD_DAYS} dias.`;
  if (cause.reason === "payment_receipts_too_large") return "Há muitos recebimentos neste período. Reduza o período ou filtre o pátio.";
  return null;
}

export function defaultPeriod(today: string): { readonly from: string; readonly to: string } { return periodRange("month", today); }

export function periodFits(from: string, to: string): boolean {
  return from <= to && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 < MAX_PERIOD_DAYS;
}

// Os filtros vivem no endereço, com nomes de quem usa: voltar para a tela encontra a lista como estava.
const STATUSES: Readonly<Record<string, ReceiptStatus>> = {
  "a-repassar": "TO_PAY", enviado: "SENT", recebido: "RECEIVED", retido: "RETAINED", liberado: "RELEASED", devolvido: "REFUNDED", margem: "PLATFORM_MARGIN",
};
const METHODS: Readonly<Record<string, ReceiptMethod>> = { pix: "pix", credito: "credit_card", debito: "debit_card", boleto: "boleto", dinheiro: "cash", cartao: "card", transferencia: "transfer", cheque: "check", "sem-forma": "unknown" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Valor que o servidor recusaria não entra. */
export function filtersFromSearch(params: URLSearchParams, today: string): ReceiptFilters {
  const pick = <Value,>(name: string, values: Readonly<Record<string, Value>>) => { const value = params.get(name); return value !== null && Object.hasOwn(values, value) ? values[value] : undefined; };
  const uuid = (name: string) => { const value = params.get(name); return value !== null && UUID.test(value) ? value : undefined; };
  const from = params.get("de");
  const to = params.get("ate");
  const period = isCivilDate(from) && isCivilDate(to) && periodFits(from, to) ? { from, to } : defaultPeriod(today);
  const page = Number(/^\d{1,5}$/.test(params.get("pagina") ?? "") ? params.get("pagina") : 1);
  return {
    ...period, search: normalizeReceiptPlate(params.get("q") ?? "") || undefined, status: pick("situacao", STATUSES), method: pick("forma", METHODS),
    yardId: uuid("patio"), branchId: uuid("filial"), recipientId: uuid("destinatario"),
    limit: RECEIPTS_PAGE_SIZE, offset: (Math.max(page, 1) - 1) * RECEIPTS_PAGE_SIZE,
  };
}

export function searchFromFilters(filters: ReceiptFilters, today: string): URLSearchParams {
  const params = new URLSearchParams();
  const put = <Value,>(name: string, values: Readonly<Record<string, Value>>, value: Value | undefined) => { const key = Object.keys(values).find((item) => values[item] === value); if (key) params.set(name, key); };
  const standard = defaultPeriod(today);
  if (filters.from !== standard.from || filters.to !== standard.to) { params.set("de", filters.from); params.set("ate", filters.to); }
  put("situacao", STATUSES, filters.status);
  put("forma", METHODS, filters.method);
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.branchId) params.set("filial", filters.branchId);
  if (filters.recipientId) params.set("destinatario", filters.recipientId);
  if (filters.search) params.set("q", filters.search);
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

export function normalizeReceiptPlate(value: string): string { return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10); }

export function isFilterableMethod(method: string | null): method is ReceiptMethod { return (RECEIPT_METHODS as readonly (string | null)[]).includes(method); }

function isCivilDate(value: string | null): value is string {
  if (value === null || !/^[12]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
