import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptPresentationHistory, adaptPresentationsResponse, adaptRepairPhotos, adaptRepairTerm, REPAIR_TERM_TYPE } from "./presentations.adapter";
import type { PresentationEvent, PresentationList, PresentationsApiContext, RepairPhoto, RepairTerm } from "./presentations.types";

export async function fetchPresentations(context: PresentationsApiContext, query: string): Promise<PresentationList> {
  let serverNow: string | null = null;
  const body = await apiRequest<unknown>(`/impound-presentations?${query}`, { ...context, onServerTime: (time) => { serverNow = time; } });
  return { ...adaptPresentationsResponse(body), serverNow };
}

export async function completePresentation(
  context: PresentationsApiContext, processId: string, presentationId: string,
  evidence: { readonly occurredAt: string; readonly reason: string; readonly proofId: string; readonly expectedVersion: number },
): Promise<void> {
  const { expectedVersion, ...fields } = evidence;
  await apiRequest<unknown>(`${presentationPath(processId, presentationId)}/complete`, {
    ...context, method: "POST", body: { ...fields, expected_version: expectedVersion },
  });
}

// F2 — corrigir o prazo: o corpo é snake_case e leva a versão lida quando o formulário abriu (trava otimista).
export async function correctPresentation(
  context: PresentationsApiContext,
  processId: string,
  presentationId: string,
  input: { readonly dueAt: string; readonly reason: string; readonly expectedVersion: number },
): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/presentations/${presentationId}`, {
    ...context,
    method: "PATCH",
    body: { due_at: input.dueAt, reason: input.reason, expected_version: input.expectedVersion },
  });
}

const presentationPath = (processId: string, presentationId: string) => `/impound-processes/${encodeURIComponent(processId)}/presentations/${encodeURIComponent(presentationId)}`;

export async function fetchPresentationDetail(context: PresentationsApiContext, processId: string, presentationId: string, signal?: AbortSignal) {
  const { data } = await apiRequest<{ readonly data: unknown }>(presentationPath(processId, presentationId), { ...context, signal });
  const [detail] = adaptPresentationsResponse({ items: [data], total: 1 }).items;
  if (!detail || detail.id !== presentationId || detail.processId !== processId || detail.version === null) {
    throw new Error("presentation_detail_contract_invalid");
  }
  return { ...detail, version: detail.version };
}

export async function voidPresentation(
  context: PresentationsApiContext, processId: string, presentationId: string,
  evidence: { readonly occurredAt: string; readonly reason: string; readonly proofId: string; readonly expectedVersion: number },
): Promise<void> {
  const { expectedVersion, ...fields } = evidence;
  await apiRequest<unknown>(`${presentationPath(processId, presentationId)}/void`, {
    ...context, method: "POST", body: { ...fields, expected_version: expectedVersion },
  });
}

export async function fetchPresentationHistory(context: PresentationsApiContext, processId: string, presentationId: string): Promise<readonly PresentationEvent[]> {
  const events = adaptPresentationHistory(await apiRequest<unknown>(`${presentationPath(processId, presentationId)}/history`, context));
  if (!events) throw new Error("presentation_history_contract_invalid");
  return events;
}

export async function fetchRepairPhotos(context: PresentationsApiContext, processId: string, presentationId: string): Promise<readonly RepairPhoto[]> {
  try {
    return adaptRepairPhotos(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/inspection/photos/history`, context), presentationId);
  } catch (error) {
    // Processo sem vistoria de entrada não tem foto nenhuma.
    if (error instanceof ApiError && error.reason === "inspection_not_found") return [];
    throw error;
  }
}

const documentsPath = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/documents`;

export async function listRepairTerms(context: PresentationsApiContext, processId: string): Promise<readonly RepairTerm[]> {
  const response = await apiRequest<{ readonly items?: unknown }>(documentsPath(processId), context);
  if (!Array.isArray(response?.items)) throw new Error("repair_term_list_contract_invalid");
  return response.items.flatMap((row) => adaptRepairTerm(row) ?? []).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
}

// Sem `documentId` o servidor guarda um termo novo e registra a impressão; com ele, registra a reimpressão.
export async function issueAndPrintRepairTerm(context: PresentationsApiContext, processId: string, presentationId: string, documentId?: string): Promise<RepairTerm> {
  const response = await apiRequest<{ readonly data?: { readonly document?: unknown; readonly print?: unknown } }>(
    `${documentsPath(processId)}/${REPAIR_TERM_TYPE}/issue-and-print`,
    { ...context, method: "POST", body: { presentation_id: presentationId, ...(documentId ? { documentId } : {}) } },
  );
  const term = adaptRepairTerm(response?.data?.document);
  if (!term || !response.data?.print) throw new Error("repair_term_contract_invalid");
  return term;
}
