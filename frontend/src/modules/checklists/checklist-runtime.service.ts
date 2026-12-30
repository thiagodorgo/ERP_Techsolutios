import { isMockMode } from "../../config/env";
import {
  acknowledgeChecklistRunFromApi,
  addChecklistMarkerFromApi,
  completeChecklistRunFromApi,
  createChecklistRunFromApi,
  getChecklistRunComparisonFromApi,
  listAvailableChecklistsFromApi,
  recordCollectionJustificationFromApi,
  reopenChecklistRunFromApi,
  renderChecklistFromApi,
  reportChecklistDivergenceFromApi,
  updateChecklistRunFromApi,
} from "./checklist-runtime.adapter";
import type { ReopenChecklistRunInput } from "./checklist-runtime.adapter";
import {
  acknowledgeMockChecklistRun,
  addMockChecklistMarker,
  completeMockChecklistRun,
  createMockChecklistRun,
  getMockChecklistRunComparison,
  listMockAvailableChecklists,
  recordMockCollectionJustification,
  renderMockChecklist,
  reopenMockChecklistRun,
  reportMockChecklistDivergence,
  updateMockChecklistRun,
} from "./checklist-runtime.mock";
import type {
  ChecklistApiContext,
  ChecklistAvailableItem,
  ChecklistDivergence,
  ChecklistMarker,
  ChecklistRenderSchema,
  ChecklistRun,
  ChecklistRunComparison,
  ChecklistRunDetails,
  CreateChecklistAcknowledgementInput,
  CreateChecklistMarkerInput,
  CreateChecklistRunInput,
  UpdateChecklistRunInput,
} from "./types";

export function listAvailableChecklists(context: ChecklistApiContext): Promise<ChecklistAvailableItem[]> {
  if (isMockMode()) return listMockAvailableChecklists();
  return listAvailableChecklistsFromApi(context);
}

export function renderChecklist(context: ChecklistApiContext, checklistId: string): Promise<ChecklistRenderSchema> {
  if (isMockMode()) return renderMockChecklist(checklistId);
  return renderChecklistFromApi(context, checklistId);
}

export function createChecklistRun(context: ChecklistApiContext, input: CreateChecklistRunInput): Promise<ChecklistRun> {
  if (isMockMode()) return createMockChecklistRun(context, input);
  return createChecklistRunFromApi(context, input);
}

export function recordCollectionJustification(context: ChecklistApiContext, runId: string, reason: string): Promise<ChecklistRun> {
  if (isMockMode()) return recordMockCollectionJustification(runId, reason);
  return recordCollectionJustificationFromApi(context, runId, reason);
}

export function updateChecklistRun(
  context: ChecklistApiContext,
  runId: string,
  input: UpdateChecklistRunInput,
): Promise<ChecklistRunDetails> {
  if (isMockMode()) return updateMockChecklistRun(runId, input);
  return updateChecklistRunFromApi(context, runId, input);
}

export function completeChecklistRun(
  context: ChecklistApiContext, runId: string, yardExit?: { readonly observation?: string },
): Promise<ChecklistRunDetails> {
  if (isMockMode()) return completeMockChecklistRun(runId);
  return completeChecklistRunFromApi(context, runId, yardExit);
}

export function addMarker(context: ChecklistApiContext, runId: string, input: CreateChecklistMarkerInput): Promise<ChecklistMarker> {
  if (isMockMode()) return addMockChecklistMarker(runId, input);
  return addChecklistMarkerFromApi(context, runId, input);
}

export function reportDivergence(
  context: ChecklistApiContext,
  runId: string,
  input: ChecklistDivergence,
): Promise<ChecklistRunDetails> {
  if (isMockMode()) return reportMockChecklistDivergence(runId, input);
  return reportChecklistDivergenceFromApi(context, runId, input);
}

export function acknowledgeRun(
  context: ChecklistApiContext,
  runId: string,
  input: CreateChecklistAcknowledgementInput,
): Promise<{ run: ChecklistRunDetails }> {
  if (isMockMode()) {
    return acknowledgeMockChecklistRun(runId, input).then(({ run }) => ({ run }));
  }

  return acknowledgeChecklistRunFromApi(context, runId, input).then(({ run }) => ({ run }));
}

export function getRunComparison(context: ChecklistApiContext, runId: string): Promise<ChecklistRunComparison> {
  if (isMockMode()) return getMockChecklistRunComparison(runId);
  return getChecklistRunComparisonFromApi(context, runId);
}

// ─── B-LEG-M02-10 fatia 10d — reabrir para correção (gestão, pela web) ───
// A correção de uma vistoria NÃO é checklist novo: o servidor publica o evento de reabertura e nunca o de criação, e a
// unidade faturada `checklist_runs_count` não cresce (A-10, `API_CONTRACTS.md` §3.6.3). A tela fala disso pelo evento
// que o ato gera — nunca rotula a sucessora como "checklist novo".
export type ChecklistRunEvent = `checklist_run.${"created" | "reopened"}`;

const CHECKLIST_REOPEN_EVENT: ChecklistRunEvent = "checklist_run.reopened";

export type ChecklistReopenOutcome = {
  /** A nova versão, em andamento, que o guincheiro preenche no aplicativo (Q6=A). */
  readonly successorRunId: string;
  /** A versão anterior, preservada e só para consulta. */
  readonly previousRunId: string;
  readonly event: ChecklistRunEvent;
};

/** Só o evento de criação conta como unidade nova de checklist. */
export function isBillableChecklistEvent(event: ChecklistRunEvent): boolean {
  return event === "checklist_run.created";
}

/** Como a tela apresenta o resultado do ato: correção (nova versão) ou checklist novo. */
export function describeChecklistReopen(outcome: ChecklistReopenOutcome): { readonly label: string; readonly message: string } {
  if (isBillableChecklistEvent(outcome.event)) {
    return { label: "Checklist novo", message: "Um checklist novo foi criado." };
  }
  return {
    label: "Correção (nova versão)",
    message: "Checklist reaberto para correção. A versão anterior ficou preservada e o guincheiro recebeu a tarefa no aplicativo. A correção não conta como checklist novo.",
  };
}

export function reopenChecklistRun(context: ChecklistApiContext, runId: string, input: ReopenChecklistRunInput): Promise<ChecklistReopenOutcome> {
  const call = isMockMode() ? reopenMockChecklistRun(runId, input) : reopenChecklistRunFromApi(context, runId, input);
  return call.then((details) => ({ successorRunId: details.run.id, previousRunId: details.previousRunId, event: CHECKLIST_REOPEN_EVENT }));
}
