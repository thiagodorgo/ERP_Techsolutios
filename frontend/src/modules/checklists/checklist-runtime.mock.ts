import type { ReopenChecklistRunInput, ReopenedChecklistRunDetails } from "./checklist-runtime.adapter";
import { listMockTenantChecklists } from "./checklist.mock";
import type {
  ChecklistAcknowledgement,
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
  TenantChecklist,
  UpdateChecklistRunInput,
} from "./types";

const runs = new Map<string, ChecklistRunDetails>();

export async function listMockAvailableChecklists(): Promise<ChecklistAvailableItem[]> {
  await wait();
  return (await listMockTenantChecklists()).filter((checklist) => checklist.status === "published");
}

export async function renderMockChecklist(checklistId: string): Promise<ChecklistRenderSchema> {
  await wait();
  const checklist = await findPublishedChecklist(checklistId);

  return {
    id: checklist.id,
    name: checklist.name,
    description: checklist.description,
    type: checklist.type,
    version: checklist.version,
    schema: checklist.schema,
    components: checklist.components,
  };
}

export async function createMockChecklistRun(context: ChecklistApiContext, input: CreateChecklistRunInput): Promise<ChecklistRun> {
  await wait();
  const checklist = await findPublishedChecklist(input.checklistId);
  const now = new Date().toISOString();
  const run: ChecklistRun = {
    id: `run_${Date.now()}`,
    tenantId: context.tenantId,
    templateId: checklist.id,
    templateVersion: checklist.version,
    checklistId: checklist.id,
    checklistVersion: checklist.version,
    type: checklist.type,
    relatedEntityType: input.relatedEntityType ?? null,
    relatedEntityId: input.relatedEntityId ?? null,
    status: "in_progress",
    startedBy: "mock-user",
    startedAt: now,
    createdAt: now,
    updatedAt: now,
    answers: input.answers ?? [],
    attachments: [],
    markers: [],
    acknowledgements: [],
  };
  runs.set(run.id, {
    run,
    answers: input.answers ?? [],
    attachments: [],
    markers: [],
    acknowledgements: [],
  });

  return run;
}

export async function updateMockChecklistRun(runId: string, input: UpdateChecklistRunInput): Promise<ChecklistRunDetails> {
  await wait();
  const details = findRun(runId);
  const run = {
    ...details.run,
    status: input.status ?? details.run.status,
    updatedAt: new Date().toISOString(),
  };
  const next = {
    ...details,
    run,
    answers: input.answers,
  };
  runs.set(runId, next);

  return next;
}

export async function completeMockChecklistRun(runId: string): Promise<ChecklistRunDetails> {
  await wait();
  const details = findRun(runId);
  const now = new Date().toISOString();
  const next = {
    ...details,
    run: {
      ...details.run,
      status: "completed" as const,
      completedAt: now,
      updatedAt: now,
    },
  };
  runs.set(runId, next);

  return next;
}

// B-LEG-M02-10 fatia 10d (EMENDA 10d-AP, item 3) — reabertura no runtime simulado, com a regra do servidor: só a
// concluída reabre, a anterior fica intacta e a nova versão nasce em andamento; a mesma chave de ação devolve a mesma
// sucessora (recibo por `clientActionId`).
const mockReopenReceipts = new Map<string, ReopenedChecklistRunDetails>();

export async function reopenMockChecklistRun(runId: string, input: ReopenChecklistRunInput): Promise<ReopenedChecklistRunDetails> {
  await wait();
  const receipt = mockReopenReceipts.get(input.clientActionId);
  if (receipt) return receipt;
  const details = findRun(runId);
  if (!["completed", "completed_with_divergence", "pending_acknowledgement"].includes(details.run.status)) {
    throw new Error("Só a vistoria concluída pode ser reaberta.");
  }
  const now = new Date().toISOString();
  const successor: ChecklistRunDetails = {
    ...details,
    run: {
      ...details.run,
      id: `run_${Date.now()}`,
      status: "in_progress",
      reopenedFromRunId: runId,
      reopenReason: input.reason.trim(),
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    },
  };
  runs.set(successor.run.id, successor);
  const result: ReopenedChecklistRunDetails = { ...successor, previousRunId: runId };
  mockReopenReceipts.set(input.clientActionId, result);
  return result;
}

export async function addMockChecklistMarker(runId: string, input: CreateChecklistMarkerInput): Promise<ChecklistMarker> {
  await wait();
  const details = findRun(runId);
  const marker: ChecklistMarker = {
    id: `marker_${Date.now()}`,
    tenantId: details.run.tenantId,
    runId,
    componentId: input.componentId,
    x: input.x,
    y: input.y,
    markerType: input.markerType,
    description: input.description,
    metadata: input.metadata,
    createdAt: new Date().toISOString(),
  };
  const next = {
    ...details,
    markers: [...details.markers, marker],
  };
  runs.set(runId, next);

  return marker;
}

export async function reportMockChecklistDivergence(runId: string, input: ChecklistDivergence): Promise<ChecklistRunDetails> {
  await wait();
  const details = findRun(runId);
  const attachment = {
    id: `att_divergence_${Date.now()}`,
    tenantId: details.run.tenantId,
    runId,
    componentId: input.componentId,
    fileUrl: input.fileUrl,
    fileName: input.fileName,
    mimeType: input.mimeType,
    metadata: {
      ...input.metadata,
      divergence: true,
    },
    createdAt: new Date().toISOString(),
  };
  const next = {
    ...details,
    run: {
      ...details.run,
      status: "pending_acknowledgement" as const,
      updatedAt: new Date().toISOString(),
    },
    attachments: [...details.attachments, attachment],
    answers: [
      ...details.answers,
      {
        componentId: input.componentId,
        value: {
          observation: input.observation,
          fileUrl: input.fileUrl,
        },
        metadata: {
          divergence: true,
        },
      },
    ],
  };
  runs.set(runId, next);

  return next;
}

export async function acknowledgeMockChecklistRun(
  runId: string,
  input: CreateChecklistAcknowledgementInput,
): Promise<{ acknowledgement: ChecklistAcknowledgement; run: ChecklistRunDetails }> {
  await wait();
  const details = findRun(runId);
  const acknowledgement: ChecklistAcknowledgement = {
    id: `ack_${Date.now()}`,
    tenantId: details.run.tenantId,
    runId,
    acknowledgedBy: "mock-user",
    message: input.message,
    observation: input.observation,
    acknowledgedAt: new Date().toISOString(),
    metadata: input.metadata,
  };
  const next = {
    ...details,
    run: {
      ...details.run,
      status: "completed_with_divergence" as const,
      completedAt: new Date().toISOString(),
    },
    acknowledgements: [...details.acknowledgements, acknowledgement],
  };
  runs.set(runId, next);

  return {
    acknowledgement,
    run: next,
  };
}

export async function recordMockCollectionJustification(runId: string, reason: string): Promise<ChecklistRun> {
  await wait();
  const details = findRun(runId);
  details.run.collectionJustification = { reason, justifiedByName: null, justifiedAt: new Date().toISOString() };
  return details.run;
}

export async function getMockChecklistRunComparison(runId: string): Promise<ChecklistRunComparison> {
  await wait();
  const details = findRun(runId);

  return {
    run: details.run,
    answers: details.answers,
    attachments: details.attachments,
    markers: details.markers,
    comparison: {
      status: details.run.status,
      divergence: details.run.status === "pending_acknowledgement" || details.run.status === "completed_with_divergence",
    },
  };
}

function findRun(runId: string): ChecklistRunDetails {
  const run = runs.get(runId);
  if (!run) throw new Error("Execução de checklist não encontrada.");
  return run;
}

async function findPublishedChecklist(checklistId: string): Promise<TenantChecklist> {
  const checklist = (await listMockAvailableChecklists()).find((item) => item.id === checklistId);
  if (!checklist) throw new Error("Checklist publicado não encontrado.");
  return checklist;
}

async function wait() {
  await new Promise((resolve) => window.setTimeout(resolve, 180));
}

/**
 * B-SAN3-22 (E3b-06) — vistorias VIVAS deste modelo no runtime simulado (em andamento ou aguardando ciência), a mesma
 * régua do servidor. O mock de modelos soma isto ao `activeRuns` que devolve, para o editor em modo simulado não
 * abrir travado por "não confirmado".
 */
export function countMockLiveRunsForChecklist(checklistId: string): number {
  let count = 0;
  for (const details of runs.values()) {
    if (details.run.templateId !== checklistId) continue;
    if (details.run.status === "in_progress" || details.run.status === "pending_acknowledgement") count += 1;
  }
  return count;
}
