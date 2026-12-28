import { toAttachmentGateError } from "../attachments/attachment.service.js";
import type { AttachmentUpload } from "../attachments/attachment.storage.js";
import { readChecklistStorageConfig } from "../checklists/storage/checklist-storage.factory.js";
import { verifyUploadContent, type UploadVerification } from "../evidence/upload-gate.js";

const REMOVAL_PHOTO_MIME_TYPES: readonly string[] = ["image/jpeg", "image/png"];

/** Recebe o escopo resolvido pelo handler após autenticar a sessão e conferir a posse do pedido. */
export function verifyAuthorityMobileRemovalPhoto(input: {
  readonly scope: {
    readonly tenantId: string;
    readonly removalRequestId: string;
    readonly photoClientActionId: string;
  };
  readonly file: Pick<AttachmentUpload["file"], "buffer" | "mimeType">;
}): Promise<UploadVerification> {
  const allowedMimeTypes = readChecklistStorageConfig().allowedMimeTypes.filter((mimeType) =>
    REMOVAL_PHOTO_MIME_TYPES.includes(mimeType),
  );

  return verifyUploadContent({
    via: "V2",
    buffer: input.file.buffer,
    declaredMimeType: input.file.mimeType,
    allowedMimeTypes,
    scan: {
      tenantId: input.scope.tenantId,
      evidenceId: input.scope.removalRequestId,
      clientEvidenceId: input.scope.photoClientActionId,
    },
  }).catch((error: unknown) => {
    throw toAttachmentGateError(error);
  });
}
