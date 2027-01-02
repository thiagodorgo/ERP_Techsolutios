import { createHash } from "node:crypto";

import { Prisma, type PrismaClient } from "@prisma/client";
import type { Request, Response } from "express";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { PrismaAttachmentRepository, RlsPrismaAttachmentRepository } from "../attachments/attachment-prisma.repository.js";
import { toAttachmentGateError } from "../attachments/attachment.service.js";
import { deleteStoredAttachmentFile, isMultipartAttachmentRequest, parseMultipartAttachmentRequest, saveAttachmentFile, type AttachmentUpload, type StoredAttachmentFile } from "../attachments/attachment.storage.js";
import { AttachmentError } from "../attachments/attachment.types.js";
import { readChecklistStorageConfig } from "../checklists/storage/checklist-storage.factory.js";
import { verifyUploadContent, type UploadVerification } from "../evidence/upload-gate.js";
import { CutoverInProgress, runPublicCutoverWork, sendCutoverConflict, type CutoverAdmission } from "../legacy-import/cutover-work.js";
import type { AuthorityMobileSessionClaims } from "./authority-mobile.session.js";

const REMOVAL_PHOTO_MIME_TYPES: readonly string[] = ["image/jpeg", "image/png"];
const AUTHORITY_REMOVAL_PHOTO_LIMIT = 4;
export const AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE = "authority_removal_photo";
export const AUTHORITY_PHOTO_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const logger = createLogger();

/** Quem envia: a sessão do aplicativo (revogável, tem linha no banco) ou a do portal, limitada às unidades da credencial. */
export type RemovalPhotoAuthor =
  | Pick<AuthorityMobileSessionClaims, "tenantId" | "credentialId" | "jti">
  | { readonly tenantId: string; readonly credentialId: string; readonly unitIds: readonly string[] };

export function findAuthorityRemovalPhotoTarget(
  client: PrismaClient, session: RemovalPhotoAuthor, targetRef: string,
): Promise<string | undefined> {
  return withTenantRls(client, session.tenantId, (tx) => findOwnedRemoval(tx, session, targetRef));
}

async function findOwnedRemoval(
  tx: Prisma.TransactionClient, session: RemovalPhotoAuthor, targetRef: string, lockAccess = false,
): Promise<string | undefined> {
  const { tenantId, credentialId } = session;
  const mobile = "jti" in session;
  if (!mobile && session.unitIds.length === 0) return undefined;
  const sessionJoin = mobile
    ? Prisma.sql`JOIN authority_mobile_sessions s ON s.tenant_id = r.tenant_id AND s.jti = ${session.jti}::uuid AND s.revoked_at IS NULL`
    : Prisma.empty;
  const unitScope = mobile ? Prisma.empty : Prisma.sql`AND r.authority_unit_id = ANY(${[...session.unitIds]}::uuid[])`;
  const accessLock = mobile ? Prisma.sql`FOR SHARE OF c, s` : Prisma.sql`FOR SHARE OF c`;
  const [row] = await tx.$queryRaw<Array<{ id: string; can_upload_photos: boolean }>>`
    SELECT r.id, c.can_upload_photos
    FROM authority_removal_requests r
    JOIN authority_credentials c ON c.tenant_id = r.tenant_id AND c.id = r.credential_id
    ${sessionJoin}
    WHERE r.tenant_id = ${tenantId}::uuid AND r.credential_id = ${credentialId}::uuid
      AND r.photo_target_ref = ${targetRef}::uuid AND c.status = 'ACTIVE'
      ${unitScope}
    ${lockAccess ? accessLock : Prisma.empty}`;
  if (row && !row.can_upload_photos) {
    throw new AttachmentError(403, "ATTACHMENT_FORBIDDEN", "FORBIDDEN", "A credencial não permite enviar fotos.");
  }
  return row?.id;
}

async function lockRemovalForPhoto(tx: Prisma.TransactionClient, tenantId: string, removalId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM authority_removal_requests
    WHERE tenant_id = ${tenantId}::uuid AND id = ${removalId}::uuid
    FOR UPDATE`;
}

export async function storeAuthorityRemovalPhoto(client: PrismaClient, input: {
  readonly session: RemovalPhotoAuthor;
  readonly targetRef: string;
  readonly removalId: string;
  readonly actionId: string;
  readonly file: AttachmentUpload["file"];
}): Promise<string | undefined> {
  const { session, targetRef, removalId, actionId, file } = input;
  const { tenantId } = session;
  const type = AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE;
  const checksum = createHash("sha256").update(file.buffer).digest("hex");
  const replayRepository = new RlsPrismaAttachmentRepository(client);
  const findReplay = () => replayRepository.findActiveByClientActionId(tenantId, type, removalId, actionId);

  // O scanner pode demorar mais que uma transação. Reenvios conhecidos não precisam escanear de novo.
  const known = await findReplay();
  const verification = known ? undefined : await verifyAuthorityMobileRemovalPhoto({
    scope: { tenantId, removalRequestId: removalId, photoClientActionId: actionId },
    file,
  }).then((value) => ({ value }), (error: unknown) => ({ error }));

  let saved: StoredAttachmentFile | undefined;
  let inserted = false;
  try {
    return await withTenantRls(client, tenantId, async (tx) => {
      await lockRemovalForPhoto(tx, tenantId, removalId);
      if (await findOwnedRemoval(tx, session, targetRef, true) !== removalId) return undefined;

      // A consulta usa a mesma chave do índice parcial attachments_idem_key. O contador vem depois do replay.
      const attachments = new PrismaAttachmentRepository(tx);
      const existing = await attachments.findActiveByClientActionId(tenantId, type, removalId, actionId);
      if (existing) {
        if (existing.checksumSha256 !== checksum) {
          throw new AttachmentError(409, "ATTACHMENT_CONFLICT", "photo_action_conflict", "A ação já tem outros bytes.");
        }
        if (existing.status !== "stored") throw new Error("A confirmação da foto está indisponível.");
        return existing.id;
      }
      const count = await tx.attachment.count({
        where: { tenant_id: tenantId, entity_type: type, entity_id: removalId, deleted_at: null },
      });
      if (count >= AUTHORITY_REMOVAL_PHOTO_LIMIT) {
        throw new AttachmentError(422, "ATTACHMENT_INVALID", "photo_limit_reached", "O pedido já tem quatro fotos.");
      }
      if (!verification) throw new Error("O estado da foto mudou durante o envio.");
      if ("error" in verification) throw verification.error;

      saved = await saveAttachmentFile({
        tenantId, entityType: type, entityId: removalId,
        upload: { ...file, originalName: file.mimeType === "image/png" ? "foto.png" : "foto.jpg" },
        verification: verification.value,
      });
      const attachment = await attachments.createAttachment({
        tenantId, entityType: type, entityId: removalId, clientActionId: actionId,
        fileUrl: saved.fileUrl, fileName: saved.fileName, extension: saved.extension,
        contentType: saved.contentType, sizeBytes: saved.sizeBytes, checksumSha256: saved.checksum,
        storageProvider: saved.storageProvider, storageKey: saved.storageKey, status: "stored",
      });
      if (!attachment) throw new Error("A foto não foi registrada.");
      inserted = true;
      return attachment.id;
    });
  } catch (error) {
    if (saved) {
      try {
        // Após erro no commit, uma nova leitura protege a foto caso só a confirmação do banco tenha se perdido.
        const committed = inserted ? await findReplay() : undefined;
        if (committed?.storageKey === saved.storageKey && committed.status === "stored") return committed.id;
        await deleteStoredAttachmentFile(saved.storageKey, saved.storageProvider);
      } catch {
        logger.error("Não foi possível confirmar ou compensar o armazenamento de uma foto de remoção.");
      }
    }
    throw error;
  }
}

async function parseRemovalPhotoUpload(request: Request): Promise<AttachmentUpload> {
  try {
    if (isMultipartAttachmentRequest(request)) {
      return await parseMultipartAttachmentRequest(request, { clientActionIdField: "photo_client_action_id" });
    }
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
  }
  throw new AttachmentError(400, "ATTACHMENT_INVALID", "invalid_multipart", "Envie a foto em multipart/form-data.");
}

/**
 * O envio da foto do pedido, um só para o aplicativo e o portal: cada porta diz quem é o autor, e o resto da regra é igual.
 * O autenticador responde a própria recusa e devolve `undefined`.
 */
export function removalPhotoUploadHandler(
  authenticate: (request: Request, response: Response) => Promise<RemovalPhotoAuthor | undefined>,
  cutoverAdmission?: CutoverAdmission,
) {
  return async (request: Request<{ photoTargetRef: string }>, response: Response): Promise<void> => {
    try {
      const session = await authenticate(request, response);
      if (!session) return;
      const targetRef = request.params.photoTargetRef;
      const notFound = { error: { code: "NOT_FOUND" } };
      if (!AUTHORITY_PHOTO_UUID.test(targetRef)) {
        response.status(404).json(notFound);
        return;
      }
      if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
        response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE" } });
        return;
      }
      const { prisma } = await import("../../database/prisma.js");
      const removalId = await findAuthorityRemovalPhotoTarget(prisma, session, targetRef);
      if (!removalId) {
        response.status(404).json(notFound);
        return;
      }
      const photo = await runPublicCutoverWork(session.tenantId, async () => {
        let upload: AttachmentUpload;
        try {
          upload = await parseRemovalPhotoUpload(request);
        } catch (error) {
          if (error instanceof AttachmentError) return { kind: "invalid_upload", error } as const;
          throw error;
        }
        const actionId = upload.clientActionId;
        if (!actionId || !AUTHORITY_PHOTO_UUID.test(actionId)) return { kind: "invalid_action" } as const;
        const photoRef = await storeAuthorityRemovalPhoto(prisma, {
          session, targetRef, removalId, actionId: actionId.toLowerCase(), file: upload.file,
        });
        return { kind: "result", photoRef } as const;
      }, cutoverAdmission);
      if (photo.kind === "invalid_upload") throw photo.error;
      if (photo.kind === "invalid_action") {
        response.status(400).json({ error: { code: "invalid_client_action_id" } });
        return;
      }
      if (!photo.photoRef) {
        response.status(404).json(notFound);
        return;
      }
      response.status(200).json({ data: { status: "stored", photo_ref: photo.photoRef } });
    } catch (error) {
      if (error instanceof CutoverInProgress) {
        sendCutoverConflict(response);
        return;
      }
      if (error instanceof AttachmentError) {
        response.status(error.statusCode).json({ error: { code: error.reason } });
        return;
      }
      logger.error("Não foi possível persistir a foto de remoção.");
      response.status(500).json({ error: { code: "photo_persistence_failed" } });
    }
  };
}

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
