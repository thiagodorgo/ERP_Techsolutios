import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { ImpoundError, type ImpoundProcess } from "./impound.types.js";

export const RECEPTION_DOCUMENT_TYPES = ["crlv", "trv"] as const;
export type ReceptionDocumentType = (typeof RECEPTION_DOCUMENT_TYPES)[number];

export type ReceptionDocumentScope = {
  readonly tenantId: string;
  readonly processId: string;
  readonly scope: EffectiveUserAccessScope;
};

export type ConfirmReceptionDocuments = ReceptionDocumentScope & {
  readonly userId: string;
  readonly version: number;
  readonly paper: readonly ReceptionDocumentType[];
};

export type ReceptionDocumentConfirmation = {
  readonly version: number;
  readonly paper: readonly ReceptionDocumentType[];
  readonly present: readonly ReceptionDocumentType[];
  readonly checkedById: string;
  readonly checkedAt: Date;
};

export function receptionDocuments(
  paper: readonly ReceptionDocumentType[],
  liveAttachments: readonly string[],
) {
  const present = new Set([...paper, ...liveAttachments]);
  const items = RECEPTION_DOCUMENT_TYPES.map((type) => ({ type, present: present.has(type) }));
  const missing = items.filter((item) => !item.present).map((item) => item.type);
  return { items, missing, missingCount: missing.length };
}

export function receptionDocumentsView(
  current: ReceptionDocumentConfirmation | undefined,
  liveAttachments: readonly string[],
) {
  return {
    ...receptionDocuments(current?.paper ?? [], liveAttachments),
    paper: current?.paper ?? [],
    version: current?.version ?? 0,
    checkedById: current?.checkedById ?? null,
    checkedAt: current?.checkedAt.toISOString() ?? null,
  };
}

export function assertReceptionDocumentScope(
  process: ImpoundProcess | undefined,
  input: ReceptionDocumentScope,
): asserts process is ImpoundProcess {
  if (!process || !canAccessScopedResource(input.scope, { yardId: process.yardId, authorityId: process.profileId })) {
    throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
  }
}

export function nextReceptionDocumentConfirmation(
  input: ConfirmReceptionDocuments,
  process: ImpoundProcess,
  current: ReceptionDocumentConfirmation | undefined,
  liveAttachments: readonly string[],
): ReceptionDocumentConfirmation {
  if (process.status !== "RECEPTION") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "reception_required", "O processo deve estar em recepção.");
  }
  const version = current?.version ?? 0;
  if (input.version !== version) {
    if (current && input.version === version - 1 && current.checkedById === input.userId &&
      RECEPTION_DOCUMENT_TYPES.every((type) => current.paper.includes(type) === input.paper.includes(type))) {
      return current;
    }
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "reception_documents_changed", "Releia a conferência antes de salvar.");
  }
  return {
    version: version + 1,
    paper: input.paper,
    present: RECEPTION_DOCUMENT_TYPES.filter((type) => input.paper.includes(type) || liveAttachments.includes(type)),
    checkedById: input.userId,
    checkedAt: new Date(),
  };
}

export type ReceptionDocumentsView = ReturnType<typeof receptionDocumentsView>;
