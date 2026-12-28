import { apiRequest } from "../../../services/api/client";
import { adaptYardCashDetail } from "../release/cash/yard-cash-session.adapter";
import type { ReleaseApiContext } from "../release/release.types";
import { normalizePlate } from "../../stock-custody/stock-custody.service";
import { adaptCashDay, adaptCashOutAnswer, adaptCashOutLimit, adaptCashHistory, adaptCashReview, adaptPendingCashOuts } from "./cash-page.adapter";
import { CASH_METHODS, type CashDayReport, type CashFilters, type CashOutAnswer, type CashHistory, type CashHistoryFilters, type CashReview, type DrawerKind, type PendingCashOuts } from "./cash-page.types";

export const CASH_PAGE_SIZES = [20, 50, 100] as const;

/** O dia não vai no pedido: "hoje" é o do servidor, no fuso do negócio, e não o do relógio do navegador. */
export function buildCashDayPath(filters: CashFilters): string {
  const query = new URLSearchParams();
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.method) query.set("method", filters.method);
  if (filters.plate) query.set("search", filters.plate);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `/yard-cash-sessions/movements?${query.toString()}`;
}

export function buildCashHistoryPath(yardId: string | undefined, filters: CashHistoryFilters): string {
  const query = new URLSearchParams();
  if (yardId) query.set("yard_id", yardId);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.personId) query.set("person_id", filters.personId);
  if (filters.onlyToReview) query.set("only", "to_review");
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `/yard-cash-sessions/history?${query.toString()}`;
}

export async function fetchCashDay(context: ReleaseApiContext, filters: CashFilters): Promise<CashDayReport> {
  return adaptCashDay(await apiRequest<unknown>(buildCashDayPath(filters), context));
}

export async function fetchCashHistory(context: ReleaseApiContext, path: string): Promise<CashHistory> {
  return adaptCashHistory(await apiRequest<unknown>(path, context));
}

const BASE = "/yard-cash-sessions";

export async function fetchClosedCashMovements(context: ReleaseApiContext, id: string, limit: number, offset: number) {
  const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return adaptYardCashDetail(await apiRequest<unknown>(`${BASE}/${encodeURIComponent(id)}?${query}`, context));
}
/** O máximo que o servidor devolve de uma vez, dos mais antigos aos mais novos. */
const MAX_PENDING = 200;

export function buildPendingCashOutsPath(yardId: string | undefined): string {
  const query = new URLSearchParams();
  if (yardId) query.set("yard_id", yardId);
  query.set("limit", String(MAX_PENDING));
  return `${BASE}/cash-outs/pending?${query.toString()}`;
}
export async function fetchPendingCashOuts(context: ReleaseApiContext, yardId: string | undefined): Promise<PendingCashOuts> {
  return adaptPendingCashOuts(await apiRequest<unknown>(buildPendingCashOutsPath(yardId), context));
}
export async function fetchCashOutLimit(context: ReleaseApiContext): Promise<string> {
  return adaptCashOutLimit(await apiRequest<unknown>(`${BASE}/cash-out-limit`, context));
}
export async function saveCashOutLimit(context: ReleaseApiContext, limitCents: number): Promise<string> {
  return adaptCashOutLimit(await apiRequest<unknown>(`${BASE}/cash-out-limit`, { ...context, method: "PATCH", body: { limit_cents: limitCents } }));
}

/** Na entrada avulsa, `destination` é o motivo e `responsible_name` é quem trouxe, como o servidor guarda. */
export type CashOutBody = {
  readonly kind: DrawerKind;
  readonly amount: string;
  readonly destination: string;
  readonly description?: string;
  readonly responsible_name?: string;
  readonly receipt?: string;
  readonly client_action_id: string;
};
export async function registerCashOut(context: ReleaseApiContext, cashSessionId: string, body: CashOutBody): Promise<CashOutAnswer> {
  const session = `${BASE}/${encodeURIComponent(cashSessionId)}`;
  if (body.kind === "supply") {
    const entry = { amount: body.amount, reason: body.destination, brought_by: body.responsible_name, client_action_id: body.client_action_id };
    return adaptCashOutAnswer(await apiRequest<unknown>(`${session}/cash-ins`, { ...context, method: "POST", body: entry }));
  }
  return adaptCashOutAnswer(await apiRequest<unknown>(`${session}/cash-outs`, { ...context, method: "POST", body }));
}
async function decide(context: ReleaseApiContext, requestId: string, act: "approve" | "reject" | "reverse", body: Record<string, unknown>): Promise<CashOutAnswer> {
  return adaptCashOutAnswer(await apiRequest<unknown>(`${BASE}/cash-outs/${encodeURIComponent(requestId)}/${act}`, { ...context, method: "POST", body }));
}
export const approveCashOut = (context: ReleaseApiContext, requestId: string) => decide(context, requestId, "approve", {});
export const rejectCashOut = (context: ReleaseApiContext, requestId: string, reason: string) => decide(context, requestId, "reject", { reason });
export const reverseCashOut = (context: ReleaseApiContext, requestId: string, reason: string) => decide(context, requestId, "reverse", { reason });
export async function reverseCashIn(context: ReleaseApiContext, cashInId: string, reason: string): Promise<CashOutAnswer> {
  return adaptCashOutAnswer(await apiRequest<unknown>(`${BASE}/cash-ins/${encodeURIComponent(cashInId)}/reverse`, { ...context, method: "POST", body: { reason } }));
}

/** Conferir a diferença de um caixa fechado (F4): o corpo é só a nota; a resposta é a marca gravada. */
export async function reviewCashSession(context: ReleaseApiContext, cashSessionId: string, note: string): Promise<CashReview> {
  return adaptCashReview(await apiRequest<unknown>(`${BASE}/${encodeURIComponent(cashSessionId)}/review`, { ...context, method: "POST", body: { note } }));
}

/** Os filtros ficam no endereço: voltar da ficha do veículo traz a mesma lista. */
export function cashFiltersFromSearch(params: URLSearchParams): CashFilters {
  const limit = CASH_PAGE_SIZES.find((size) => String(size) === params.get("por")) ?? CASH_PAGE_SIZES[0];
  const page = Math.max(1, Number.parseInt(params.get("pagina") ?? "1", 10) || 1);
  return {
    yardId: params.get("patio") || undefined,
    method: CASH_METHODS.find((method) => method === params.get("forma")),
    plate: normalizePlate(params.get("placa") ?? "") || undefined,
    limit,
    offset: (page - 1) * limit,
  };
}

export function searchFromCashFilters(filters: CashFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.method) params.set("forma", filters.method);
  if (filters.plate) params.set("placa", filters.plate);
  if (filters.limit !== CASH_PAGE_SIZES[0]) params.set("por", String(filters.limit));
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}
