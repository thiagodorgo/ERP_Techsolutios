import { readAllApiPages } from "../../../services/api/read-all-api-pages";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptServiceQuoteLineList, adaptServiceQuoteResponse, adaptServiceQuotesResponse, adaptWorkOrderYard } from "./service-quotes.adapter";
import { buildApproveBody, buildRejectBody, type QuoteApproveVehicle } from "./service-quote-approve.model";
import type {
  ServiceQuoteApproveResult,
  ServiceQuoteLineList,
  ServiceQuoteRow,
  ServiceQuoteShareResult,
  ServiceQuotesApiContext,
  ServiceQuotesData,
  ServiceQuotesFilters,
  WorkOrderYard,
} from "./service-quotes.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listServiceQuotesFromApi(
  context: ServiceQuotesApiContext,
  params: Partial<ServiceQuotesFilters> = {}, options: { readonly allPages?: boolean } = {},
): Promise<ServiceQuotesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await (options.allPages ? readAllApiPages<unknown> : apiRequest<unknown>)(`/service-quotes${buildQuery(params)}`, context);
    return adaptServiceQuotesResponse(response, "api");
  } catch (error) {
    return {
      ...(error instanceof ApiError && (error.status === 401 || error.status === 403) ? { refused: true } : {}),
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Orçamentos.",
    };
  }
}

/** O orçamento inteiro (com observações e a versão atual). Resposta estranha é falha, nunca orçamento vazio. */
export async function getServiceQuote(context: ServiceQuotesApiContext, id: string): Promise<ServiceQuoteRow> {
  const quote = adaptServiceQuoteResponse(await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(id)}`, context));
  if (!quote) throw new Error("Não foi possível ler o orçamento.");
  return quote;
}

/** O pátio da ordem de serviço, que é o do orçamento dela. */
export async function getWorkOrderYard(context: ServiceQuotesApiContext, workOrderId: string): Promise<WorkOrderYard> {
  const query = new URLSearchParams({ work_order_id: workOrderId });
  const yard = adaptWorkOrderYard(await apiRequest<unknown>(`/service-quotes/options/work-order-yard?${query.toString()}`, context));
  if (!yard) throw new Error("Não foi possível ler o pátio da ordem de serviço.");
  return yard;
}

// O corpo de criar e completar é montado por `buildServiceQuoteBody` (`service-quote-form.model.ts`).
export async function createServiceQuote(context: ServiceQuotesApiContext, body: Record<string, unknown>): Promise<ServiceQuoteRow | null> {
  return adaptServiceQuoteResponse(await apiRequest<unknown>("/service-quotes", { ...context, method: "POST", body }));
}

export async function updateServiceQuote(
  context: ServiceQuotesApiContext,
  id: string,
  body: Record<string, unknown>,
): Promise<ServiceQuoteRow | null> {
  return adaptServiceQuoteResponse(await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(id)}`, { ...context, method: "PATCH", body }));
}

// Pela situação só se anula; aprovar e recusar têm rota própria.
export async function voidServiceQuote(context: ServiceQuotesApiContext, id: string): Promise<ServiceQuoteRow | null> {
  const response = await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(id)}/status`, {
    ...context,
    method: "PATCH",
    body: { status: "void" },
  });
  return adaptServiceQuoteResponse(response);
}

// Ω3F-4c — linhas-de-item do orçamento (aba Orçamento do hub). GET /service-quotes/:id/items.
// Leitura defensiva; o TOTAL é agregado no backend (o front nunca soma). Mock → vazio (D-007).
export async function listServiceQuoteItems(
  context: ServiceQuotesApiContext,
  quoteId: string,
): Promise<ServiceQuoteLineList> {
  if (isMockMode()) return { items: [], totalAmount: 0, currency: "BRL" };
  const response = await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(quoteId)}/items`, context);
  return adaptServiceQuoteLineList(response);
}

// Ω3F-4b — aprova o orçamento → cria OS (idempotente). Resposta: { data: { ...quote, workOrderId } }.
// Leitura defensiva: aceita tanto data.quote aninhado quanto o quote espalhado com workOrderId ao lado.
export async function approveServiceQuote(
  context: ServiceQuotesApiContext,
  quote: Pick<ServiceQuoteRow, "id" | "version">,
  vehicle?: QuoteApproveVehicle,
): Promise<ServiceQuoteApproveResult> {
  if (isMockMode()) return { quote: null, workOrderId: null };
  const response = await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(quote.id)}/approve`, {
    ...context,
    method: "POST",
    body: buildApproveBody(quote, vehicle),
  });
  const data = readEnvelope(response);
  const nested = readObject(data.quote);
  const quoteSource = nested ?? data;
  const workOrderId =
    readOptionalString(data.workOrderId ?? data.work_order_id) ??
    readOptionalString(quoteSource.createdWorkOrderId ?? quoteSource.created_work_order_id);
  return { quote: adaptServiceQuoteResponse(quoteSource), workOrderId };
}

// Recusa o orçamento em rascunho, com o motivo. A resposta traz o orçamento já recusado.
export async function rejectServiceQuote(
  context: ServiceQuotesApiContext,
  quote: Pick<ServiceQuoteRow, "id" | "version">,
  reason: string,
): Promise<ServiceQuoteRow | null> {
  const response = await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(quote.id)}/reject`, {
    ...context,
    method: "POST",
    body: buildRejectBody(quote, reason),
  });
  return adaptServiceQuoteResponse(response);
}

// Ω3F-4b — compartilhar o orçamento. Resposta: { data: { shareToken, sharePath } }.
export async function shareServiceQuote(
  context: ServiceQuotesApiContext,
  id: string,
): Promise<ServiceQuoteShareResult> {
  if (isMockMode()) return { shareToken: null, sharePath: null };
  const response = await apiRequest<unknown>(`/service-quotes/${encodeURIComponent(id)}/share`, {
    ...context,
    method: "POST",
    body: {},
  });
  const data = readEnvelope(response);
  return {
    shareToken: readOptionalString(data.shareToken ?? data.share_token),
    sharePath: readOptionalString(data.sharePath ?? data.share_path),
  };
}

function buildQuery(params: Partial<ServiceQuotesFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("is_active", "true");
  if (params.isActive === "inactive") query.set("is_active", "false");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.workOrderId?.trim()) query.set("work_order_id", params.workOrderId.trim());
  return query.size ? `?${query.toString()}` : "";
}

// Desembrulha o envelope `{ data }` do backend com tolerância a shape (nunca lança).
function readEnvelope(response: unknown): Record<string, unknown> {
  const record = readObject(response) ?? {};
  return readObject(record.data) ?? record;
}

function readObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}
