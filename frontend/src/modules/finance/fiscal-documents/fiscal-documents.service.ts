import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptFiscalDocumentDetail, adaptFiscalDocumentsPage, adaptFiscalProcessSummaries, adaptIssuedDocument, type FiscalProcessSummary } from "./fiscal-documents.adapter";
import type { FiscalApiContext, FiscalDocumentDetail, FiscalDocumentsPage, FiscalDocumentsQuery, FiscalDocumentStatus, FiscalRecipientRole } from "./fiscal-documents.types";

// B-NFSE-TELA (F2) — cada função é a rota REAL de `src/modules/fiscal/fiscal.routes.ts`. Todo filtro vai ao servidor; o
// front não filtra nem soma dinheiro. Erros propagam o `ApiError` (a tela precisa do `status`/`reason` para falar).
// Modo mock: lista vazia honesta (D-007), nunca nota inventada. R-E2E-JWT: TypeScript puro.

/** Teto da página do servidor (`pageSize` 1..100). */
export const FISCAL_PAGE_MAX = 100;

export function fiscalDocumentsPath(query: FiscalDocumentsQuery): string {
  const params = new URLSearchParams();
  params.set("page", String(Math.max(1, query.page)));
  params.set("pageSize", String(Math.min(Math.max(1, query.pageSize), FISCAL_PAGE_MAX)));
  if (query.status) params.set("status", query.status);
  if (query.yardId) params.set("yardId", query.yardId);
  if (query.processId) params.set("processId", query.processId);
  return `/fiscal/documents?${params}`;
}

const EMPTY_PAGE: FiscalDocumentsPage = {
  items: [],
  summary: { total: 0, byStatus: { DRAFT: 0, PROCESSING: 0, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 0, CANCELLING: 0, CANCELLED: 0 }, stuck: 0, totalAmount: "0.00" },
  pagination: { page: 1, pageSize: 0, totalItems: 0, totalPages: 1 },
};

export async function listFiscalDocuments(context: FiscalApiContext, query: FiscalDocumentsQuery): Promise<FiscalDocumentsPage> {
  if (isMockMode()) return EMPTY_PAGE;
  return adaptFiscalDocumentsPage(await apiRequest<unknown>(fiscalDocumentsPath(query), context));
}

export async function getFiscalDocument(context: FiscalApiContext, documentId: string): Promise<FiscalDocumentDetail> {
  return adaptFiscalDocumentDetail(await apiRequest<unknown>(`/fiscal/documents/${encodeURIComponent(documentId)}`, context));
}

/**
 * Emitir a nota de UM serviço. `clientActionId` é a chave de idempotência: reenviar com a mesma chave devolve a mesma
 * nota (o servidor não duplica). O servidor responde 202 com a situação gravada — normalmente "na fila de envio", nunca
 * "emitida": a confirmação vem da prefeitura, depois.
 */
export async function issueNfse(
  context: FiscalApiContext,
  target: { readonly processId: string; readonly chargeId: string },
  body: { readonly recipientRole: FiscalRecipientRole; readonly clientActionId: string },
): Promise<{ readonly id: string; readonly status: FiscalDocumentStatus }> {
  const path = `/impound-processes/${encodeURIComponent(target.processId)}/charges/${encodeURIComponent(target.chargeId)}/nfse`;
  return adaptIssuedDocument(await apiRequest<unknown>(path, { ...context, method: "POST", body: { recipientRole: body.recipientRole, client_action_id: body.clientActionId } }));
}

/** Teto de processos por pedido de resumo (o servidor aceita 1..100). */
export const FISCAL_SUMMARY_MAX = 100;

/** Resumo fiscal dos processos da página visível, num pedido só (sem N+1). O servidor só conta pátio visível. */
export async function listFiscalProcessSummaries(context: FiscalApiContext, processIds: readonly string[]): Promise<readonly FiscalProcessSummary[]> {
  const ids = [...new Set(processIds)].slice(0, FISCAL_SUMMARY_MAX);
  if (ids.length === 0 || isMockMode()) return [];
  return adaptFiscalProcessSummaries(await apiRequest<unknown>(`/fiscal/process-summaries?processIds=${ids.map(encodeURIComponent).join(",")}`, context));
}
