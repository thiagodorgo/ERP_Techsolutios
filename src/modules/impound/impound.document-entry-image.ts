import type { Attachment } from "../attachments/attachment.types.js";
import { USER_TERM_IDENTITY_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { ENTRY_INSPECTION_LOGO_RETENTION } from "../attachments/attachment.repository.js";
import { resolveStoredAttachmentDownload, type AttachmentDownload } from "../attachments/attachment.storage.js";
import { resolveChecklistAttachmentDownload } from "../checklists/checklist-attachment.storage.js";
import type { ChecklistRepository, RepositoryRunDetails } from "../checklists/checklist.repository.js";
import type { ImpoundChecklistLinkRepository } from "./impound.checklist-link.repository.js";
import type { InspectionPhotoAttachment } from "./impound.intake.types.js";
import type { ImpoundProcessDocument } from "./impound.document.types.js";

type ImageReaders = {
  readonly attachments: { findById(tenantId: string, id: string): Promise<Attachment | undefined> };
  readonly inspectionPhotos: {
    getInspectionPhotoAttachment(tenantId: string, processId: string, id: string, includeInvalidated: boolean): Promise<InspectionPhotoAttachment | undefined>;
  };
  readonly checklists: Pick<ChecklistRepository, "getRun">;
  readonly links: Pick<ImpoundChecklistLinkRepository, "listChecklistRunsForProcess">;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function row(value: unknown, index: number) {
  return Array.isArray(value) ? record(value[index]) : undefined;
}

export async function readEntryDocumentImage(
  document: ImpoundProcessDocument,
  slot: unknown,
  readers: ImageReaders,
): Promise<AttachmentDownload | undefined> {
  if (document.documentType !== "ENTRY_INSPECTION_TERM" || typeof slot !== "string") return undefined;
  const { tenantId, processId } = document;
  const fields = record(document.payload.documentFields);
  const print = record(fields?.print);
  if (!print) return undefined;

  if (slot === "timbre") {
    const id = record(print.header)?.logoAttachmentId;
    if (typeof id !== "string") return undefined;
    const logo = await readers.attachments.findById(tenantId, id);
    if (logo?.entityType === "branch" && logo.status === "stored" && logo.metadata[ENTRY_INSPECTION_LOGO_RETENTION] === true) {
      return resolveStoredAttachmentDownload(logo);
    }
    return undefined;
  }

  const photo = /^foto-(10|[0-9])$/.exec(slot);
  if (photo) {
    const id = row(print.photos, Number(photo[1]))?.attachmentId;
    if (typeof id !== "string") return undefined;
    const file = await readers.inspectionPhotos.getInspectionPhotoAttachment(tenantId, processId, id, true);
    return file ? resolveStoredAttachmentDownload(file) : undefined;
  }

  const signature = /^assinatura-([01])$/.exec(slot);
  if (!signature && slot !== "carteira") return undefined;
  const index = slot === "carteira" ? 0 : Number(signature?.[1]);
  const item = row(print.signatures, index);
  const id = slot === "carteira" ? item?.functionalCardAttachmentId : item?.attachmentId;
  if (typeof id !== "string") return undefined;
  if (index === 0) {
    const identity = await readers.attachments.findById(tenantId, id);
    if (identity?.entityType === USER_TERM_IDENTITY_ENTITY_TYPE && identity.entityId === fields?.completedBy
      && identity.status === "stored" && identity.metadata.documentType === (slot === "carteira" ? "functional_card" : "signature")) {
      return resolveStoredAttachmentDownload(identity);
    }
  }

  if (slot === "carteira") return undefined;
  const linked = await readers.links.listChecklistRunsForProcess(tenantId, processId);
  const inspection = record(print.inspection);
  const historical = inspection && !Object.hasOwn(inspection, "legacyItems") && Array.isArray(inspection.items);
  const runs: { id: string; linkedRoot?: string }[] = [];
  for (const link of linked.filter(({ role }) => role === "custody_yard")) {
    runs.push({ id: link.id });
    if (link.currentRunId && link.currentRunId !== link.id) {
      runs.push({ id: link.currentRunId, ...(historical ? { linkedRoot: link.id } : {}) });
    }
  }
  const source = record(document.payload.sourceAct);
  if (typeof item?.checklistRunId === "string" && source?.kind === "INTAKE_INSPECTION_VERSION") {
    // O id vem exclusivamente do retrato que o servidor congelou antes de registrar a emissão.
    runs.unshift({ id: item.checklistRunId });
  }

  // O retrato antigo só tem o id do anexo. Procura entre a vistoria vigente e
  // a raiz vinculada para recuperar a assinatura mesmo após outra reabertura.
  const loaded = new Map<string, RepositoryRunDetails | null>();
  for (const run of runs) {
    let runId: string | undefined = run.id;
    const seen = new Set<string>();
    while (runId && !seen.has(runId)) {
      seen.add(runId);
      if (!loaded.has(runId)) loaded.set(runId, await readers.checklists.getRun(tenantId, runId));
      const details = loaded.get(runId);
      const file = details?.attachments.find((attachment) => attachment.id === id);
      if (file) return resolveChecklistAttachmentDownload(file);
      runId = run.linkedRoot && runId !== run.linkedRoot ? details?.run.reopenedFromRunId : undefined;
    }
  }
  return undefined;
}
