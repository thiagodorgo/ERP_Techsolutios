import { isMockMode } from "../../../config/env";
import { ApiError, apiBlobRequest, apiRequest } from "../../../services/api/client";
import { FiscalContractError, adaptFiscalActionResult, adaptFiscalDaily, adaptFiscalDocumentDetail, adaptFiscalDocumentsPage, adaptFiscalProcessSummaries, adaptFiscalReport, adaptIssuedDocument, adaptNfseEligibility, adaptNfseProcessTotals, type FiscalProcessSummary, type NfseProcessTotals } from "./fiscal-documents.adapter";
import { isFiscalServicePending } from "./fiscal-documents.labels";
import type { FiscalActionResult, FiscalApiContext, FiscalDaily, FiscalDocumentDetail, FiscalDocumentsPage, FiscalDocumentsQuery, FiscalDocumentStatus, FiscalRecipientRole, FiscalReport, NfseAttempt, NfseEligibility } from "./fiscal-documents.types";

// B-NFSE-TELA (F2) — cada função é a rota REAL de `src/modules/fiscal/fiscal.routes.ts`. Todo filtro vai ao servidor; o
// front não filtra nem soma dinheiro. Erros propagam o `ApiError` (a tela precisa do `status`/`reason` para falar).
// Modo mock: lista vazia honesta (D-007), nunca nota inventada. R-E2E-JWT: TypeScript puro.

/** Teto da página do servidor (`pageSize` 1..100). */
export const FISCAL_PAGE_MAX = 100;

export function fiscalDocumentsPath(query: FiscalDocumentsQuery): string {
  const params = filterParams(query);
  const paged = new URLSearchParams({ page: String(Math.max(1, query.page)), pageSize: String(Math.min(Math.max(1, query.pageSize), FISCAL_PAGE_MAX)) });
  return `/fiscal/documents?${[paged, params].filter((part) => part.size > 0).join("&")}`;
}

/** Os filtros da lista, iguais na página, no relatório e nas emissões por dia. */
function filterParams(query: FiscalDocumentsFilterQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.yardId) params.set("yardId", query.yardId);
  if (query.processId) params.set("processId", query.processId);
  if (query.archived === true) params.set("archived", "true");
  if (query.q) params.set("q", query.q);
  if (query.issuedFrom && query.issuedTo) {
    params.set("issued_from", query.issuedFrom);
    params.set("issued_to", query.issuedTo);
  }
  if (query.sort) params.set("sort", query.sort);
  return params;
}

export type FiscalDocumentsFilterQuery = Omit<FiscalDocumentsQuery, "page" | "pageSize">;

const EMPTY_REPORT_TOTAL = { totalItems: 0, totalAmountCents: 0 };

/** O conjunto filtrado inteiro (o servidor recusa acima de 100 notas; nunca corta calado). */
export async function getFiscalReport(context: FiscalApiContext, query: FiscalDocumentsFilterQuery): Promise<FiscalReport> {
  if (isMockMode()) return { generatedAt: new Date().toISOString(), items: [], ...EMPTY_REPORT_TOTAL };
  return adaptFiscalReport(await apiRequest<unknown>(`/fiscal/documents/report?${filterParams(query)}`, context));
}

/** As notas do filtro por dia de emissão; sem período, os últimos 30 dias. */
export async function getFiscalDaily(context: FiscalApiContext, query: FiscalDocumentsFilterQuery): Promise<FiscalDaily> {
  if (isMockMode()) return { from: "", to: "", days: [], ...EMPTY_REPORT_TOTAL, previous: { from: "", to: "", ...EMPTY_REPORT_TOTAL } };
  return adaptFiscalDaily(await apiRequest<unknown>(`/fiscal/documents/daily-summary?${filterParams(query)}`, context));
}

const EMPTY_PAGE: FiscalDocumentsPage = {
  items: [],
  summary: { total: 0, byStatus: { DRAFT: 0, PROCESSING: 0, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 0, CANCELLING: 0, CANCELLED: 0 }, stuck: 0, totalAmount: "0.00" },
  filteredSummary: null,
  pagination: { page: 1, pageSize: 0, totalItems: 0, totalPages: 1 },
  totalAmountCents: 0,
};

const documentPath = (documentId: string) => `/fiscal/documents/${encodeURIComponent(documentId)}`;

export async function listFiscalDocuments(context: FiscalApiContext, query: FiscalDocumentsQuery): Promise<FiscalDocumentsPage> {
  if (isMockMode()) return EMPTY_PAGE;
  return adaptFiscalDocumentsPage(await apiRequest<unknown>(fiscalDocumentsPath(query), context));
}

export async function getFiscalDocument(context: FiscalApiContext, documentId: string): Promise<FiscalDocumentDetail> {
  return adaptFiscalDocumentDetail(await apiRequest<unknown>(documentPath(documentId), context));
}

/** `POST /fiscal/documents/:id/refresh` — consulta a prefeitura de novo. Sem corpo. */
export async function refreshFiscalDocument(context: FiscalApiContext, documentId: string): Promise<FiscalActionResult> {
  return adaptFiscalActionResult(await apiRequest<unknown>(`${documentPath(documentId)}/refresh`, { ...context, method: "POST" }));
}

/**
 * `POST /fiscal/documents/:id/cancel` — pede o cancelamento (202). `clientActionId` é a chave de idempotência da JANELA:
 * repetir depois de falha de rede reusa a chave e o motivo, e o servidor não duplica o pedido.
 */
export async function cancelFiscalDocument(context: FiscalApiContext, documentId: string, body: { readonly reason: string; readonly clientActionId: string }): Promise<FiscalActionResult> {
  return adaptFiscalActionResult(await apiRequest<unknown>(`${documentPath(documentId)}/cancel`, { ...context, method: "POST", body: { reason: body.reason, client_action_id: body.clientActionId } }));
}

/** `POST /fiscal/documents/:id/archive` — tira a nota REJEITADA da lista (o histórico fica). */
export async function archiveFiscalDocument(context: FiscalApiContext, documentId: string, body: { readonly clientActionId: string }): Promise<FiscalActionResult> {
  return adaptFiscalActionResult(await apiRequest<unknown>(`${documentPath(documentId)}/archive`, { ...context, method: "POST", body: { client_action_id: body.clientActionId } }));
}

/**
 * F19 — a prévia da emissão, sem efeito no servidor. Sem `attempt`, diz se a cobrança tem serviço fiscal; com `attempt`,
 * o servidor também procura a ação desta chave, e ela vale antes da configuração de hoje. A cobrança sem serviço fiscal
 * volta como resultado "pending"; toda outra recusa segue como `ApiError`.
 */
export async function previewNfse(
  context: FiscalApiContext,
  target: { readonly processId: string; readonly chargeId: string },
  options: { readonly attempt?: NfseAttempt; readonly reissue?: boolean } = {},
): Promise<NfseEligibility> {
  const params = new URLSearchParams();
  if (options.attempt) {
    params.set("clientActionId", options.attempt.clientActionId);
    params.set("recipientRole", options.attempt.recipientRole);
  }
  if (options.reissue === true) params.set("reissue", "true");
  const query = params.size > 0 ? `?${params}` : "";
  try {
    return adaptNfseEligibility(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(target.processId)}/charges/${encodeURIComponent(target.chargeId)}/nfse/eligibility${query}`, context));
  } catch (error) {
    if (error instanceof ApiError && isFiscalServicePending(error)) return { status: "pending", canManageSelectedYard: error.canManageSelectedYard === true };
    throw error;
  }
}

/**
 * Emitir a nota de UM serviço. `clientActionId` é a chave de idempotência: reenviar com a mesma chave devolve a mesma
 * nota (o servidor não duplica). O servidor responde 202 com a situação gravada — normalmente "na fila de envio", nunca
 * "emitida": a confirmação vem da prefeitura, depois. `reissue` é a intenção explícita de emitir OUTRA nota para um
 * serviço cuja última nota foi cancelada: só o gesto na própria linha a manda. Sem ela, o servidor recusa
 * (`reissue_required`); o lote nunca a manda.
 */
export async function issueNfse(
  context: FiscalApiContext,
  target: { readonly processId: string; readonly chargeId: string },
  body: { readonly recipientRole: FiscalRecipientRole; readonly clientActionId: string; readonly reissue?: boolean },
): Promise<{ readonly id: string; readonly status: FiscalDocumentStatus }> {
  const path = `/impound-processes/${encodeURIComponent(target.processId)}/charges/${encodeURIComponent(target.chargeId)}/nfse`;
  return adaptIssuedDocument(await apiRequest<unknown>(path, { ...context, method: "POST", body: { recipientRole: body.recipientRole, client_action_id: body.clientActionId, ...(body.reissue === true ? { reissue: true } : {}) } }));
}

/**
 * O arquivo oficial da nota de UM serviço, repassado pelo servidor. Só passa se for mesmo um PDF: página de erro ou
 * arquivo vazio nunca vira "nota". O tipo é fixado aqui, para a aba nunca interpretar os bytes como outra coisa.
 */
export async function fetchNfsePdf(context: FiscalApiContext, target: { readonly processId: string; readonly chargeId: string }): Promise<Blob> {
  return checkedPdf(await apiBlobRequest(`/impound-processes/${encodeURIComponent(target.processId)}/charges/${encodeURIComponent(target.chargeId)}/nfse/pdf`, context));
}

/** O arquivo oficial DESTA nota (`GET /fiscal/documents/:id/print`): só emitida ou cancelada tem um. */
export async function fetchFiscalDocumentPdf(context: FiscalApiContext, documentId: string): Promise<Blob> {
  return checkedPdf(await apiBlobRequest(`/fiscal/documents/${encodeURIComponent(documentId)}/print`, context));
}

function checkedPdf(file: Awaited<ReturnType<typeof apiBlobRequest>>): Blob {
  if (file.contentType?.split(";")[0]!.trim().toLowerCase() !== "application/pdf" || file.blob.size === 0) throw new FiscalContractError("arquivo da nota inválido");
  return new Blob([file.blob], { type: "application/pdf" });
}

/** Teto de processos por pedido de resumo (o servidor aceita 1..100). */
export const FISCAL_SUMMARY_MAX = 100;

/** Resumo fiscal dos processos da página visível, num pedido só (sem N+1). O servidor só conta pátio visível. */
export async function listFiscalProcessSummaries(context: FiscalApiContext, processIds: readonly string[]): Promise<readonly FiscalProcessSummary[]> {
  const ids = [...new Set(processIds)].slice(0, FISCAL_SUMMARY_MAX);
  if (ids.length === 0 || isMockMode()) return [];
  return adaptFiscalProcessSummaries(await apiRequest<unknown>(`/fiscal/process-summaries?processIds=${ids.map(encodeURIComponent).join(",")}`, context));
}

/** O fechamento das notas do processo, somado no servidor. Sem dado no ambiente de demonstração: `null`. */
export async function getNfseProcessTotals(context: FiscalApiContext, processId: string): Promise<NfseProcessTotals | null> {
  if (isMockMode()) return null;
  return adaptNfseProcessTotals(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/nfse`, context));
}
