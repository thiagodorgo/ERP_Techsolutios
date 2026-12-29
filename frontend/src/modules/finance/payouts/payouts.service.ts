import { apiRequest } from "../../../services/api/client";
import { adaptPayoutDetail, adaptPayoutList, adaptPayoutSummary } from "./payouts.adapter";
import type { PayoutDetail, PayoutFilters, PayoutList, PayoutSummary, PayoutView } from "./payouts.types";

export const PAYOUTS_API_PATH = "/payouts";
export const PAYOUTS_PAGE_SIZE = 25;
export type PayoutsApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export function buildPayoutsPath(filters: PayoutFilters): string {
  const query = new URLSearchParams();
  if (filters.view) query.set("view", filters.view);
  if (filters.yardId) query.set("yardId", filters.yardId);
  if (filters.plate) query.set("plate", filters.plate);
  if (filters.month) query.set("month", filters.month);
  query.set("page", String(filters.page));
  query.set("pageSize", String(PAYOUTS_PAGE_SIZE));
  return `${PAYOUTS_API_PATH}?${query.toString()}`;
}

export async function fetchPayouts(filters: PayoutFilters, context: PayoutsApiContext): Promise<PayoutList> {
  return adaptPayoutList(await apiRequest<unknown>(buildPayoutsPath(filters), context));
}
export async function fetchPayoutSummary(context: PayoutsApiContext): Promise<PayoutSummary> {
  return adaptPayoutSummary(await apiRequest<unknown>(`${PAYOUTS_API_PATH}/summary`, context));
}
export async function fetchPayoutDetail(payoutId: string, context: PayoutsApiContext): Promise<PayoutDetail> {
  return adaptPayoutDetail(await apiRequest<unknown>(`${PAYOUTS_API_PATH}/${encodeURIComponent(payoutId)}`, context));
}

const VIEW_PARAM: Readonly<Record<PayoutView, string>> = { to_pay: "a-repassar", settled: "repassado", retained: "retido", month_fees: "tarifas-do-mes", month_taxes: "impostos-do-mes" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O servidor busca por letras e números, até 10. */
export function normalizePlate(value: string): string { return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10); }

/** Os filtros vivem no endereço. Valor que o servidor recusaria não entra. */
export function filtersFromSearch(params: URLSearchParams): PayoutFilters {
  const yardId = params.get("patio") ?? "";
  const month = params.get("mes") ?? "";
  const page = params.get("pagina") ?? "";
  return {
    view: (Object.keys(VIEW_PARAM) as PayoutView[]).find((view) => VIEW_PARAM[view] === params.get("ver")),
    yardId: UUID.test(yardId) ? yardId : undefined,
    plate: normalizePlate(params.get("placa") ?? "") || undefined,
    month: /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : undefined,
    page: /^[1-9]\d{0,4}$/.test(page) ? Number(page) : 1,
  };
}

export function searchFromFilters(filters: PayoutFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.view) params.set("ver", VIEW_PARAM[filters.view]);
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.plate) params.set("placa", filters.plate);
  if (filters.month) params.set("mes", filters.month);
  if (filters.page > 1) params.set("pagina", String(filters.page));
  return params;
}
