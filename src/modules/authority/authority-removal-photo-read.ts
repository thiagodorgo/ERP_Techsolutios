import type { Prisma, PrismaClient } from "@prisma/client";
import type { Request, RequestHandler, Response } from "express";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { resolveStoredAttachmentDownload } from "../attachments/attachment.storage.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { sniffMimeType } from "../evidence/content-sniff.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import { readAndVerifyLegacyMediaObject } from "../legacy-import/media/verify.js";
import { AUTHORITY_PHOTO_UUID, AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE } from "./authority-mobile-removal-photo.js";
import { authorityRemovalReachYards } from "./authority-removal.types.js";

type AuthorPrincipal = { readonly tenantId: string; readonly credentialId: string };
type PortalAuthorPrincipal = AuthorPrincipal & { readonly unitIds: readonly string[] };
type TriagePrincipal = { readonly tenantId: string; readonly userId: string };

const logger = createLogger();
const NOT_FOUND = { error: { code: "NOT_FOUND" } };
const UNAVAILABLE = { error: { code: "PHOTO_STORAGE_UNAVAILABLE" } };

async function readAuthorPhotoOrigins(
  tx: Prisma.TransactionClient, principal: AuthorPrincipal, targetRef: string, unitIds?: readonly string[],
): Promise<readonly string[] | undefined> {
  if (unitIds?.length === 0) return undefined;
  const row = await tx.authorityRemovalRequest.findFirst({
    where: {
      tenant_id: principal.tenantId,
      credential_id: principal.credentialId,
      photo_target_ref: targetRef,
      ...(unitIds && { authority_unit_id: { in: [...unitIds] } }),
      credential: { status: "ACTIVE" },
    },
    select: { id: true },
  });
  return row ? [row.id] : undefined;
}

async function readTriagePhotoOrigins(
  tx: Prisma.TransactionClient, principal: TriagePrincipal, callId: string,
): Promise<readonly string[] | undefined> {
  const reach = await readEffectiveReachInTx(tx, principal);
  const rows = await tx.$queryRaw<Array<{
    id: string; yard_id: string | null; process_yard_id: string | null; status: string;
  }>>`
    SELECT r.id, r.yard_id, ip.yard_id AS process_yard_id, r.status
    FROM authority_removal_requests r
    LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
    WHERE r.tenant_id = ${principal.tenantId}::uuid
      AND (r.id = ${callId}::uuid OR r.merged_into_id = ${callId}::uuid)`;
  const call = rows.find((row) => row.id === callId);
  const reaches = (yards: readonly string[]) => reach.organizationWide || yards.some((yard) => reach.yardIds.has(yard));
  if (!call || !reaches(authorityRemovalReachYards(call.status, call.yard_id, call.process_yard_id))) return undefined;

  // A origem com pátio próprio conserva seu recorte depois da união. A origem sem pátio
  // explícito ou vindo do processo pode seguir o chamado que já foi autorizado.
  return [...new Set(rows.filter((row) => {
    if (row.id === callId) return true;
    const originYard = row.yard_id ?? row.process_yard_id;
    return originYard === null || reach.organizationWide || reach.yardIds.has(originYard);
  }).map(({ id }) => id))];
}

/** A união administrativa redireciona as origens para o principal vigente. */
export async function readFieldPhotoOrigins(
  tx: Prisma.TransactionClient, tenantId: string, workOrderId: string,
): Promise<string[]> {
  const origins = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT origin.id
    FROM authority_removal_requests principal
    JOIN authority_removal_requests origin
      ON origin.tenant_id = principal.tenant_id
      AND (origin.id = principal.id OR origin.merged_into_id = principal.id)
    WHERE principal.tenant_id = ${tenantId}::uuid
      AND principal.work_order_id = ${workOrderId}::uuid
      AND principal.merged_into_id IS NULL`;
  return origins.map(({ id }) => id);
}

const photoSelection = {
  id: true,
  content_type: true,
  storage_provider: true,
  storage_key: true,
  size_bytes: true,
  checksum_sha256: true,
} satisfies Prisma.AttachmentSelect;

type StoredPhoto = Prisma.AttachmentGetPayload<{ select: typeof photoSelection }>;

function photoMime(value: string | null | undefined): "image/png" | "image/jpeg" | undefined {
  if (value === "image/png" || value === "image/jpeg") return value;
  return undefined;
}

/** O chamador resolve o alcance do pai e fornece só IDs de origem permitidos, sob RLS. */
export function selectStoredAuthorityRemovalPhotos(
  tx: Prisma.TransactionClient, tenantId: string, originIds: readonly string[], photoRef?: string,
): Promise<StoredPhoto[]> {
  return tx.attachment.findMany({
    where: {
      tenant_id: tenantId,
      entity_type: AUTHORITY_REMOVAL_PHOTO_ENTITY_TYPE,
      entity_id: { in: [...originIds] },
      status: "stored",
      deleted_at: null,
      content_type: { in: ["image/jpeg", "image/png"] },
      ...(photoRef === undefined ? {} : { id: photoRef }),
    },
    select: photoSelection,
    orderBy: [{ uploaded_at: "asc" }, { id: "asc" }],
  });
}

/** Compartilhado com a porta atribuída da OS, depois da autorização do pai e das origens. */
export async function sendAuthorityRemovalPhotos(
  response: Response, tenantId: string, photos: readonly StoredPhoto[] | undefined, photoRef?: string,
): Promise<void> {
  response.setHeader("Cache-Control", "private, no-store");
  if (!photos || (photoRef !== undefined && photos.length === 0)) {
    response.status(404).json(NOT_FOUND);
    return;
  }
  if (photoRef === undefined) {
    response.json({ data: photos.map(({ id, content_type }) => ({ photo_ref: id, content_type })) });
    return;
  }

  const photo = photos[0]!;
  try {
    const mimeType = photoMime(photo.content_type);
    if (!mimeType || photo.size_bytes === null || !photo.checksum_sha256) throw new Error("photo_metadata_invalid");
    const fileName = mimeType === "image/png" ? "foto.png" : "foto.jpg";
    const stored = await resolveStoredAttachmentDownload({
      tenantId,
      fileName,
      storageProvider: photo.storage_provider ?? undefined,
      storageKey: photo.storage_key ?? undefined,
    });
    const body = await readAndVerifyLegacyMediaObject({
      body: stored.body,
      expectedSizeBytes: photo.size_bytes,
      expectedChecksumSha256: photo.checksum_sha256,
    });
    if (sniffMimeType(body) !== mimeType) throw new Error("photo_mime_invalid");
    // Envia só depois de conferir o objeto inteiro. Nenhum nome ou metadado do storage aqui.
    await sendVerifiedFile(response, { body, fileName });
  } catch {
    logger.warn("Não foi possível ler a foto de remoção no armazenamento.");
    response.status(503).json(UNAVAILABLE);
  }
}

type ReadPhotoOrigins<Principal> = (
  tx: Prisma.TransactionClient, principal: Principal, parentRef: string,
) => Promise<readonly string[] | undefined>;

function photoReadHandler<Principal extends { readonly tenantId: string }>(
  parentParam: "photoTargetRef" | "callId",
  authenticate: (request: Request, response: Response) => Promise<Principal | undefined>,
  readOrigins: ReadPhotoOrigins<Principal>,
): RequestHandler {
  async function select(client: PrismaClient, principal: Principal, parent: string, photoRef: string | undefined) {
    return withTenantRls(client, principal.tenantId, async (tx) => {
      const origins = await readOrigins(tx, principal, parent);
      return origins && selectStoredAuthorityRemovalPhotos(tx, principal.tenantId, origins, photoRef);
    });
  }

  return async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    try {
      const principal = await authenticate(request, response);
      if (!principal) return;
      const parent = request.params[parentParam];
      const photo = request.params.photoRef;
      if (typeof parent !== "string" || !AUTHORITY_PHOTO_UUID.test(parent)
        || (photo !== undefined && (typeof photo !== "string" || !AUTHORITY_PHOTO_UUID.test(photo)))) {
        response.status(404).json(NOT_FOUND);
        return;
      }
      if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
        response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE" } });
        return;
      }
      const { prisma } = await import("../../database/prisma.js");
      const photoRef = photo?.toLowerCase();
      const photos = await select(prisma, principal, parent.toLowerCase(), photoRef);
      await sendAuthorityRemovalPhotos(response, principal.tenantId, photos, photoRef);
    } catch {
      logger.error("Não foi possível consultar as fotos de remoção.");
      response.status(500).json({ error: { code: "PHOTO_READ_FAILED" } });
    }
  };
}

export function authorPhotoReadHandler(
  authenticate: (request: Request, response: Response) => Promise<AuthorPrincipal | undefined>,
): RequestHandler {
  return photoReadHandler("photoTargetRef", authenticate, readAuthorPhotoOrigins);
}

export function portalAuthorPhotoReadHandler(
  authenticate: (request: Request, response: Response) => Promise<PortalAuthorPrincipal | undefined>,
): RequestHandler {
  return photoReadHandler("photoTargetRef", authenticate, (tx, principal, targetRef) =>
    readAuthorPhotoOrigins(tx, principal, targetRef, principal.unitIds ?? []));
}

export function triagePhotoReadHandler(
  authenticate: (request: Request) => TriagePrincipal,
): RequestHandler {
  return photoReadHandler("callId", async (request) => authenticate(request), readTriagePhotoOrigins);
}
