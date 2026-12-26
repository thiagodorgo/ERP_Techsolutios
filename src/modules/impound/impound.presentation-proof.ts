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
      AND status = 'stored' AND deleted_at IS NULL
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

function invalidProof() {
  return new PresentationError(400, "PRESENTATION_INVALID", "invalid_presentation_proof", "A stored proof for this act is required.");
}
