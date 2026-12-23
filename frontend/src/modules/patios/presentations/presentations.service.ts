import { apiRequest } from "../../../services/api/client";
import { adaptPresentationsResponse } from "./presentations.adapter";
import type { PresentationList, PresentationsApiContext } from "./presentations.types";

export async function fetchPresentations(context: PresentationsApiContext, query: string): Promise<PresentationList> {
  return adaptPresentationsResponse(await apiRequest<unknown>(`/impound-presentations?${query}`, context));
}

// F2 — marcar como apresentado: sem corpo; a organização e o pátio vêm da sessão, nunca do corpo.
export async function completePresentation(context: PresentationsApiContext, processId: string, presentationId: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${processId}/presentations/${presentationId}/complete`, { ...context, method: "POST" });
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
