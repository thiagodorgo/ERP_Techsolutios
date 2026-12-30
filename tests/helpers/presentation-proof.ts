import assert from "node:assert/strict";
import { getMemoryAttachmentRepositoryForTests } from "../../src/modules/attachments/attachment.service.js";

export async function storedPresentationProof(
  tenantId: string,
  entityId: string,
  entityType: "impound_presentation" | "process_notification" = "impound_presentation",
): Promise<string> {
  const proof = await getMemoryAttachmentRepositoryForTests().createAttachment({
    tenantId, entityType, entityId, fileUrl: "https://example.invalid/comprovante",
  });
  assert.ok(proof);
  return proof.id;
}

export async function presentationAct(tenantId: string, presentationId: string, occurredAt = new Date()) {
  return {
    occurredAt: occurredAt.toISOString(),
    expected_version: 1,
    reason: "Comprovante conferido",
    proofId: await storedPresentationProof(tenantId, presentationId),
  };
}
