import type { Prisma } from "@prisma/client";
import { PresentationError } from "./impound.presentation.types.js";
import { parseRequiredUuid } from "./impound.validators.js";

export const PRESENTATION_PROOF_ENTITY = "impound_presentation";
export const NOTIFICATION_PROOF_ENTITY = "process_notification";
export type PresentationProofTarget = {
  readonly entityType: typeof PRESENTATION_PROOF_ENTITY | typeof NOTIFICATION_PROOF_ENTITY;
  readonly entityId: string;
};

export function requirePresentationAuthor(userId: string | undefined): string {
  if (typeof userId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(userId)) {
    throw new PresentationError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
  }
  return userId;
}

export function requirePresentationActEvidence(reason: unknown, proofId: unknown, reasonCode = "invalid_act_reason") {
  const description = typeof reason === "string" ? reason.trim() : "";
  if (!description || description.length > 500) {
    throw new PresentationError(400, "PRESENTATION_INVALID", reasonCode, "reason must contain between 1 and 500 characters.");
  }
  return { reason: description, proofId: parseRequiredUuid(proofId, "proofId") };
}

export async function requireStoredPresentationProofTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  proofId: string,
  target: PresentationProofTarget,
  presentationId?: string,
): Promise<void> {
  const [row] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM attachments
    WHERE tenant_id = ${tenantId}::uuid AND id = ${proofId}::uuid
      AND ((entity_type = ${target.entityType} AND entity_id = ${target.entityId}::uuid)
        OR (entity_type = ${PRESENTATION_PROOF_ENTITY} AND entity_id = ${presentationId ?? null}::uuid))
      AND status = 'stored' AND deleted_at IS NULL AND purge_requested_at IS NULL
    FOR SHARE
  `;
  if (!row) throw invalidProof();
}

export async function requireStoredPresentationProofInMemory(
  tenantId: string,
  proofId: string,
  target: PresentationProofTarget,
  presentationId?: string,
): Promise<void> {
  const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
  const attachment = await getMemoryAttachmentRepositoryForTests().findById(tenantId, proofId);
  const matchesTarget = attachment?.entityType === target.entityType && attachment.entityId === target.entityId;
  const matchesPresentation = attachment?.entityType === PRESENTATION_PROOF_ENTITY && attachment.entityId === presentationId;
  if (!attachment || (!matchesTarget && !matchesPresentation) || attachment.status !== "stored") throw invalidProof();
}

export function parseActDate(value: unknown): Date {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? new Date(value) : undefined;
  const isoDay = typeof value === "string" ? value.slice(0, 10) : "";
  const calendar = new Date(`${isoDay}T12:00:00.000Z`);
  if (!date || !Number.isFinite(date.getTime()) || date > new Date()
      || !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== isoDay
      || typeof value !== "string" || Number(value.slice(11, 13)) > 23) {
    throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_act_date", "occurredAt must be a valid instant in the past or present.");
  }
  return date;
}

export function validateRepairIssueDate(value: unknown): void {
  if (value !== undefined && value !== null && value !== "") parseActDate(value);
}

function invalidProof() {
  return new PresentationError(400, "PRESENTATION_INVALID", "invalid_presentation_proof", "A stored proof for this act is required.");
}
