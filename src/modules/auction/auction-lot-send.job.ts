import type { PrismaClient } from "@prisma/client";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import type { JobEnvelope, JobPayload } from "../../infra/jobs/job.types.js";
import { resolveStoredAttachmentDownload } from "../attachments/attachment.storage.js";
import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { canAccessLotVehicles } from "./auction-lot-dispatch.scope.js";
import { PrismaLegacyArchiveReadRepository } from "../legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyProcessPhotoGateway } from "../legacy-archive/legacy-process-photos.js";
import { standardizePhoto } from "../owner-portal/photo-standardizer.js";
import {
  LocalAuctionLotArtifactStore,
  createDefaultAuctionLotArtifactStore,
  matchesAuctionLotArtifact,
  type AuctionLotArtifact,
  type AuctionLotArtifactStore,
} from "./auction-lot-artifact-store.js";
import { issueLotLink, openLotLink, protectRetryLinks, unprotectRetryLinks, LOT_LINK_TTL_MS } from "./auction-lot-link.js";
import { SEND_PROVIDER_STARTED } from "./auction-lot-outbox.job.js";
import { buildLotMail, DisabledAuctionLotMailer } from "./auction-lot-mailer.js";
import { buildLotPackage, readLegacyLotPhotos, type LotPackageSnapshot } from "./auction-lot-package.js";
import { auctionLotNumberMaxSql } from "./auction-prisma.repository.js";
import type { AuctionLotHandOver } from "./auction-lot-handover.js";

export async function assertPreparedArtifact(
  store: AuctionLotArtifactStore,
  artifact: AuctionLotArtifact,
  expectedBytes: number,
): Promise<void> {
  const head = await store.head(artifact);
  if (head.bytes !== expectedBytes) throw new Error("artifact_verification_failed");
}

type PrepareRow = {
  lot_id: string; process_id: string; yard_id: string | null; profile_id: string;
  lot_number: string; vehicle_plate: string | null; vehicle_chassis: string | null; vehicle_renavam: string | null;
  vehicle_brand: string | null; vehicle_model: string | null; vehicle_color: string | null; vehicle_year: number | null;
  vehicle_category: string | null; days_in_yard: number; renajud: boolean; photo_refs: string[];
};

async function loadPrepareSnapshot(client: PrismaClient, tenantId: string, dispatchId: string, accessScopes: UserAccessScopeReader): Promise<{
  version: number; snapshot: LotPackageSnapshot;
}> {
  return withTenantRls(client, tenantId, async (tx) => {
    // A trava do evento serializa a numeração com os demais preparos e com a inclusão de lotes.
    const [dispatch] = await tx.$queryRaw<Array<{ event_id: string; version: number; actor_id: string; branch_id: string | null; event_branch_id: string | null }>>`
      SELECT d.event_id::text, d.version, d.created_by::text AS actor_id, d.branch_id::text, e.branch_id::text AS event_branch_id
        FROM auction_lot_dispatches d
        JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
       WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND d.status='PREPARING'
       FOR NO KEY UPDATE OF e, d
    `;
    if (!dispatch) throw new Error("lot_prepare_unavailable");

    await tx.$executeRaw`
      WITH previous AS (
        ${auctionLotNumberMaxSql(tenantId, dispatch.event_id)}
      ), pending AS (
        SELECT l.id, (previous.last_number + row_number() OVER (ORDER BY l.created_at, l.id))::text AS next_number
          FROM auction_lot_dispatch_items i
          JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
          CROSS JOIN previous
         WHERE i.tenant_id=${tenantId}::uuid AND i.dispatch_id=${dispatchId}::uuid
           AND l.event_id=${dispatch.event_id}::uuid AND l.lot_number IS NULL
           AND l.status='PLANNED' AND l.withdrawn_at IS NULL
      )
      UPDATE auction_lots l
         SET lot_number=lpad(pending.next_number, greatest(3, length(pending.next_number)), '0'), updated_at=now()
        FROM pending
       WHERE l.tenant_id=${tenantId}::uuid AND l.event_id=${dispatch.event_id}::uuid AND l.id=pending.id
         AND l.lot_number IS NULL AND l.status='PLANNED' AND l.withdrawn_at IS NULL
    `;

    const rows = await tx.$queryRaw<PrepareRow[]>`
      SELECT l.id::text AS lot_id, l.lot_number, p.id::text AS process_id, p.yard_id::text, p.profile_id::text,
             p.vehicle_plate, p.vehicle_chassis, p.vehicle_renavam, p.vehicle_brand, p.vehicle_model,
             p.vehicle_color, p.vehicle_year, p.vehicle_category,
             greatest(0, floor(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP-p.entered_at)) / 86400))::int AS days_in_yard,
             public.renajud_ativo(p.tenant_id, p.id) AS renajud,
             ARRAY(
               SELECT a.id::text
                 FROM impound_intake_inspections ins
                 JOIN attachments a ON a.tenant_id=ins.tenant_id AND a.entity_type='impound_intake_inspection'
                   AND a.entity_id=ins.id AND a.status='stored' AND a.deleted_at IS NULL
                WHERE ins.tenant_id=p.tenant_id AND ins.process_id=p.id AND a.content_type LIKE 'image/%'
                ORDER BY a.created_at, a.id
             ) AS photo_refs
        FROM auction_lot_dispatch_items i
        JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
        JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
       WHERE i.tenant_id=${tenantId}::uuid AND i.dispatch_id=${dispatchId}::uuid AND l.event_id=${dispatch.event_id}::uuid
         AND l.status='PLANNED' AND l.withdrawn_at IS NULL
       ORDER BY CASE WHEN l.lot_number ~ '^[0-9]+$' THEN l.lot_number::numeric END NULLS LAST, l.lot_number, l.id
    `;
    if (!rows.length) throw new Error("lot_prepare_unavailable");
    const scope = await resolveActorAccessScope(accessScopes, { tenantId, userId: dispatch.actor_id });
    if (!canAccessScopedResource(scope, { branchId: dispatch.branch_id }) ||
        !canAccessScopedResource(scope, { branchId: dispatch.event_branch_id }) ||
        !canAccessLotVehicles(scope, rows.map(row => row.yard_id))) {
      throw new LotPrepareScopeChanged();
    }
    return {
      version: dispatch.version,
      snapshot: {
        eventPublicId: dispatch.event_id,
        vehicles: rows.map((row) => {
          const canReadPhotos = canAccessScopedResource(scope, { yardId: row.yard_id, authorityId: row.profile_id });
          return {
            publicId: row.lot_id.replaceAll("-", "").slice(0, 8),
            data: {
              lotNumber: row.lot_number,
              plate: row.vehicle_plate,
              chassis: row.vehicle_chassis,
              renavam: row.vehicle_renavam,
              brand: row.vehicle_brand,
              model: row.vehicle_model,
              color: row.vehicle_color,
              year: row.vehicle_year,
              category: row.vehicle_category,
              daysInYard: row.days_in_yard,
              renajud: row.renajud,
            },
            photoRefs: canReadPhotos ? row.photo_refs : [],
            legacyProcessId: canReadPhotos ? row.process_id : undefined,
          };
        }),
      },
    };
  });
}

async function readAndStandardizePhoto(client: PrismaClient, tenantId: string, attachmentId: string): Promise<Buffer> {
  const attachment = await withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{
      tenant_id: string; file_name: string | null; content_type: string | null; size_bytes: number | null;
      storage_provider: string | null; storage_key: string | null;
    }>>`
      SELECT tenant_id::text,file_name,content_type,size_bytes,storage_provider,storage_key
        FROM attachments
       WHERE tenant_id=${tenantId}::uuid AND id=${attachmentId}::uuid
         AND entity_type='impound_intake_inspection' AND status='stored' AND deleted_at IS NULL
    `;
    return rows[0];
  });
  if (!attachment) throw new Error("lot_photo_unavailable");
  const download = await resolveStoredAttachmentDownload({
    tenantId: attachment.tenant_id,
    fileName: attachment.file_name ?? undefined,
    contentType: attachment.content_type ?? undefined,
    sizeBytes: attachment.size_bytes ?? undefined,
    storageProvider: attachment.storage_provider ?? undefined,
    storageKey: attachment.storage_key ?? undefined,
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of download.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 25 * 1024 * 1024) throw new Error("lot_photo_too_large");
    chunks.push(buffer);
  }
  return standardizeLotPhoto(Buffer.concat(chunks));
}

async function standardizeLotPhoto(photo: Buffer): Promise<Buffer> {
  return (await standardizePhoto(photo, {
    policyVersion: "auction-photo-1600-v1", maxLongestSide: 1600, jpegQuality: 80, watermark: false,
  })).bytes;
}

class LotPrepareScopeChanged extends Error {
  constructor() {
    super("lot_prepare_scope_changed");
  }
}

async function failPreparation(client: PrismaClient, tenantId: string, dispatchId: string, reason: string, attempts: number): Promise<void> {
  await withTenantRls(client, tenantId, (tx) => tx.$executeRaw`
    WITH failed AS (
      UPDATE auction_lot_dispatches SET status='FAILED',updated_at=now()
       WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid AND status='PREPARING'
       RETURNING id
    )
    UPDATE auction_lot_dispatch_outboxes o
       SET status='FAILED',attempts=${attempts}::int,next_attempt_at=NULL,processed_at=now(),last_error_code=${reason},
           payload=coalesce(o.payload,'{}'::jsonb) ||
           jsonb_build_object('prepare_error',${reason}::text,'prepare_attempts',${attempts}::int)
      FROM failed
     WHERE o.tenant_id=${tenantId}::uuid AND o.dispatch_id=failed.id
       AND o.event_type='auction.lot_dispatch.created'
  `);
}

export function createAuctionLotDispatchPrepareJobHandler(dependencies?: {
  client: PrismaClient; store: AuctionLotArtifactStore; accessScopes?: UserAccessScopeReader;
}) {
  return async (payload: JobPayload, job: JobEnvelope): Promise<void> => {
    const tenantId = job.tenantId;
    const dispatchId = typeof payload.dispatch_id === "string" ? payload.dispatch_id : "";
    if (!tenantId || !dispatchId) throw new Error("lot_prepare_job_context_required");
    const client = dependencies?.client ?? (await import("../../database/prisma.js")).prisma;
    const accessScopes = dependencies?.accessScopes ?? new RlsUserAccessScopeRepository(client);
    let failureReason = "lot_prepare_read_failed";
    try {
      const { version, snapshot } = await loadPrepareSnapshot(client, tenantId, dispatchId, accessScopes);
      failureReason = "lot_prepare_artifact_failed";
      const store = dependencies?.store ?? createDefaultAuctionLotArtifactStore();
      if (env.NODE_ENV === "production") await store.assertPermanentRetention({ prefix: tenantId });
      await writePreparedArtifact(client, store, tenantId, dispatchId, version, snapshot);
    } catch (error) {
      const attempts = job.attempts + 1;
      if (error instanceof LotPrepareScopeChanged) {
        await failPreparation(client, tenantId, dispatchId, error.message, attempts);
        return;
      }
      if (attempts >= job.maxAttempts) {
        await failPreparation(client, tenantId, dispatchId, failureReason, attempts);
      }
      throw error;
    }
  };
}

async function writePreparedArtifact(
  client: PrismaClient, store: AuctionLotArtifactStore, tenantId: string, dispatchId: string, version: number, snapshot: LotPackageSnapshot,
): Promise<void> {
  const stagingRoot = path.resolve(env.CHECKLIST_STORAGE_LOCAL_DIR, ".auction-lot-staging");
  await mkdir(stagingRoot, { recursive: true });
  const tempDirectory = await mkdtemp(path.join(stagingRoot, "package-"));
  const filePath = path.join(tempDirectory, "package.zip");
  try {
    const legacyPhotos = new LegacyProcessPhotoGateway(new PrismaLegacyArchiveReadRepository(client));
    const result = await buildLotPackage(
      snapshot,
      (ref) => readAndStandardizePhoto(client, tenantId, ref),
      createWriteStream(filePath, { flags: "wx" }),
      async function* (processId) {
        for await (const photo of readLegacyLotPhotos(legacyPhotos, tenantId, processId)) {
          yield await standardizeLotPhoto(photo);
        }
      },
    );
    const input = { tenantId, dispatchId, version, filePath, sha256: result.sha256, bytes: result.bytes };
    const uploaded = store instanceof LocalAuctionLotArtifactStore ? undefined : await store.put(input);
    await withTenantRls(client, tenantId, async (tx) => {
      let artifact = uploaded;
      if (store instanceof LocalAuctionLotArtifactStore) {
        const [preparing] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM auction_lot_dispatches
           WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid AND status='PREPARING' AND version=${version}
           FOR NO KEY UPDATE
        `;
        if (!preparing) throw new Error("lot_prepare_state_changed");
        artifact = await store.replaceUnpublished(input);
      }
      if (!artifact) throw new Error("artifact_verification_failed");
      const { sha256, bytes } = input;
      await assertPreparedArtifact(store, { tenantId, ref: artifact.ref }, bytes);
      const changed = await tx.$executeRaw`
        UPDATE auction_lot_dispatches
           SET status='READY',artifact_ref=${artifact.ref},artifact_sha256=${sha256},artifact_bytes=${bytes},ready_at=now(),updated_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid AND status='PREPARING' AND version=${version}
      `;
      if (changed !== 1) throw new Error("lot_prepare_state_changed");
      // A prévia só fica visível junto com o ZIP verificado e o estado READY.
      await tx.$executeRaw`
        UPDATE auction_lot_dispatch_outboxes
           SET payload=coalesce(payload,'{}'::jsonb) || jsonb_build_object(
             'lots_without_photos', ${JSON.stringify(result.lotsWithoutPhotos)}::jsonb,
             'vehicles_without_photos', ${JSON.stringify(result.vehiclesWithoutPhotos)}::jsonb
           )
         WHERE tenant_id=${tenantId}::uuid AND dispatch_id=${dispatchId}::uuid
           AND event_type='auction.lot_dispatch.created' AND idempotency_key=${`${dispatchId}:created`}
      `;
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

type SendRow = {
  dispatch_id: string; recipient_email: string; artifact_ref: string; attempt_id: string;
  artifact_sha256: string | null; artifact_bytes: bigint | null;
  sender_email: string; cc_emails: string[]; subject: string;
  download_id: string; download_hash: string; download_expires_at: Date;
  confirm_id: string; confirm_hash: string; confirm_expires_at: Date;
  has_withdrawn_lot: boolean;
};

async function loadSend(client: PrismaClient, tenantId: string, attemptId: string): Promise<SendRow | null> {
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<SendRow[]>`
      SELECT d.id::text AS dispatch_id,d.recipient_email,d.artifact_ref,d.artifact_sha256,d.artifact_bytes,a.id::text AS attempt_id,
             a.sender_email,a.cc_emails,a.subject,
             dt.id::text AS download_id,dt.token_hash AS download_hash,dt.expires_at AS download_expires_at,
             ct.id::text AS confirm_id,ct.token_hash AS confirm_hash,ct.expires_at AS confirm_expires_at,
             EXISTS (SELECT 1 FROM auction_lot_dispatch_items i
               JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
              WHERE i.tenant_id=${tenantId}::uuid AND i.dispatch_id=d.id AND l.withdrawn_at IS NOT NULL) AS has_withdrawn_lot
        FROM auction_lot_dispatch_attempts a
        JOIN auction_lot_dispatches d ON d.tenant_id=a.tenant_id AND d.id=a.dispatch_id
        JOIN auction_lot_dispatch_tokens dt ON dt.tenant_id=a.tenant_id AND dt.attempt_id=a.id AND dt.kind='DOWNLOAD'
        JOIN auction_lot_dispatch_tokens ct ON ct.tenant_id=a.tenant_id AND ct.attempt_id=a.id AND ct.kind='CONFIRM'
       WHERE a.tenant_id=${tenantId}::uuid AND a.id=${attemptId}::uuid AND a.status='PENDING'
    `;
    const row = rows[0];
    if (!row) {
      const terminal = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM auction_lot_dispatch_attempts
         WHERE tenant_id=${tenantId}::uuid AND id=${attemptId}::uuid AND status IN ('SENT', 'FAILED')
      `;
      if (terminal.length > 0) return null;
    }
    if (!row || !row.artifact_ref || !row.sender_email || !row.subject) throw new Error("lot_send_unavailable");
    return row;
  });
}

async function loadRetryLinks(client: PrismaClient, tenantId: string, row: SendRow, fallbackBase: string): Promise<{ base: string; download: string; confirm: string }> {
  return withTenantRls(client, tenantId, async (tx) => {
    const outboxes = await tx.$queryRaw<Array<{ id: string; protected_links: string | null }>>`
      SELECT o.id::text, o.payload->>'protected_links' AS protected_links FROM auction_lot_dispatch_outboxes o
        JOIN auction_lot_dispatch_attempts a ON a.tenant_id=o.tenant_id AND a.dispatch_id=o.dispatch_id
       WHERE o.tenant_id=${tenantId}::uuid AND o.dispatch_id=${row.dispatch_id}::uuid
         AND o.event_type='auction.lot_dispatch.send_requested' AND o.payload->>'attempt_id'=${row.attempt_id}
         AND a.id=${row.attempt_id}::uuid AND a.status='PENDING'
       FOR UPDATE OF o`;
    const outbox = outboxes[0];
    if (!outbox) throw new Error("lot_send_outbox_unavailable");
    if (outbox.protected_links) {
      const links = await unprotectRetryLinks(outbox.protected_links, tenantId, row.attempt_id);
      const [download, confirm] = await Promise.all([
        openLotLink(links.download, new Date(row.download_expires_at.getTime() - LOT_LINK_TTL_MS)),
        openLotLink(links.confirm, new Date(row.confirm_expires_at.getTime() - LOT_LINK_TTL_MS)),
      ]);
      if (download?.tenantId !== tenantId || download.tokenId !== row.download_id || download.kind !== "DOWNLOAD" || download.nonceHash !== row.download_hash ||
          confirm?.tenantId !== tenantId || confirm.tokenId !== row.confirm_id || confirm.kind !== "CONFIRM" || confirm.nonceHash !== row.confirm_hash) {
        throw new Error("lot_link_hash_mismatch");
      }
      return links;
    }
    const download = await issueLotLink({ tenantId, tokenId: row.download_id, kind: "DOWNLOAD", now: new Date(row.download_expires_at.getTime() - LOT_LINK_TTL_MS) });
    const confirm = await issueLotLink({ tenantId, tokenId: row.confirm_id, kind: "CONFIRM", now: new Date(row.confirm_expires_at.getTime() - LOT_LINK_TTL_MS) });
    if (download.nonceHash !== row.download_hash || confirm.nonceHash !== row.confirm_hash) throw new Error("lot_link_hash_mismatch");
    const links = { base: fallbackBase, download: download.envelope, confirm: confirm.envelope };
    const protectedLinks = await protectRetryLinks({ tenantId, attemptId: row.attempt_id, ...links });
    const updated = await tx.$executeRaw`
      UPDATE auction_lot_dispatch_outboxes SET payload=coalesce(payload,'{}'::jsonb) || jsonb_build_object('protected_links',${protectedLinks}::text)
       WHERE tenant_id=${tenantId}::uuid AND id=${outbox.id}::uuid`;
    if (updated !== 1) throw new Error("lot_send_outbox_unavailable");
    return links;
  });
}

async function markOutcome(
  client: PrismaClient, tenantId: string, row: SendRow,
  outcome: { messageId?: string; errorCode?: string }, managed = false,
): Promise<boolean> {
  return withTenantRls(client, tenantId, async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE auction_lot_dispatches
         SET status=CASE
               WHEN ${outcome.messageId ? "SENT" : "FAILED"}::text='FAILED' THEN 'FAILED'
               WHEN status IN ('CONFIRMED','SUPERSEDED') THEN status
               ELSE 'SENT'
             END,
             updated_at=now()
       WHERE tenant_id=${tenantId}::uuid AND id=${row.dispatch_id}::uuid
         AND (status <> 'SUPERSEDED' OR ${Boolean(outcome.messageId)})
         AND (NOT ${managed} OR status IN ('SENDING','CONFIRMED','SUPERSEDED'))
    `;
    if (updated === 0) return false;
    let accepted = false;
    if (outcome.messageId) {
      const written = await tx.$executeRaw`
        UPDATE auction_lot_dispatch_attempts SET status='SENT',message_id=${outcome.messageId},completed_at=now(),error_code=NULL
         WHERE tenant_id=${tenantId}::uuid AND id=${row.attempt_id}::uuid AND status='PENDING'
           AND (NOT ${managed} OR (error_code=${SEND_PROVIDER_STARTED} AND NOT EXISTS (
             SELECT 1 FROM auction_lot_dispatch_attempts newer
              WHERE newer.tenant_id=${tenantId}::uuid AND newer.dispatch_id=${row.dispatch_id}::uuid
                AND newer.attempt_no > (SELECT attempt_no FROM auction_lot_dispatch_attempts
                                         WHERE tenant_id=${tenantId}::uuid AND id=${row.attempt_id}::uuid)
           )))
      `;
      if (managed && written !== 1) throw new Error("lot_send_attempt_changed");
      accepted = written === 1;
    } else {
      const written = await tx.$executeRaw`
        UPDATE auction_lot_dispatch_attempts SET status='FAILED',error_code=${outcome.errorCode ?? "mail_failed"},completed_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${row.attempt_id}::uuid AND status='PENDING'
           AND (NOT ${managed} OR error_code IS NULL)
      `;
      if (managed && written !== 1) throw new Error("lot_send_attempt_changed");
      await tx.$executeRaw`UPDATE auction_lot_dispatch_tokens SET revoked_at=now() WHERE tenant_id=${tenantId}::uuid AND attempt_id=${row.attempt_id}::uuid AND revoked_at IS NULL`;
    }
    await tx.$executeRaw`
      UPDATE auction_lot_dispatch_outboxes o
         SET payload=payload-'protected_links' || CASE WHEN ${accepted}
           THEN jsonb_build_object('passage_actor_id', d.updated_by, 'passage_version', d.version)
           ELSE '{}'::jsonb END
        FROM auction_lot_dispatches d
       WHERE o.tenant_id=${tenantId}::uuid AND o.dispatch_id=${row.dispatch_id}::uuid
         AND d.tenant_id=o.tenant_id AND d.id=o.dispatch_id
         AND o.event_type='auction.lot_dispatch.send_requested' AND o.payload->>'attempt_id'=${row.attempt_id}`;
    return accepted;
  });
}

export function createAuctionLotDispatchSendJobHandler(dependencies?: {
  client: PrismaClient;
  mailer: { send(message: ReturnType<typeof buildLotMail>): Promise<{ messageId: string }> };
  store?: Pick<AuctionLotArtifactStore, "open">;
  reserveDelivery?: (tenantId: string, outboxId: string, dispatchId: string, attemptId: string) => Promise<boolean>;
  handOver?: AuctionLotHandOver;
}) {
  return async (payload: JobPayload, job: JobEnvelope): Promise<void> => {
    const tenantId = job.tenantId;
    const attemptId = typeof payload.attempt_id === "string" ? payload.attempt_id : "";
    if (!tenantId || !attemptId) throw new Error("lot_send_job_context_required");
    // O handler registrado sem provedor também precisa preservar os pedidos pendentes.
    if (!dependencies || dependencies.mailer instanceof DisabledAuctionLotMailer) return;
    const { client: prisma, mailer, reserveDelivery } = dependencies;
    const managed = reserveDelivery !== undefined;
    const row = await loadSend(prisma, tenantId, attemptId);
    if (row === null) return;
    if (row.has_withdrawn_lot) {
      await markOutcome(prisma, tenantId, row, { errorCode: "lot_changed_before_send" }, managed);
      return;
    }
    // Uma retomada anterior ao provedor reaproveita os links persistidos.
    let accepted: { messageId: string };
    try {
      const links = await loadRetryLinks(prisma, tenantId, row, (env.PORTAL_CORS_ORIGINS[0] ?? "").replace(/\/$/, ""));
      const store = dependencies.store ?? createDefaultAuctionLotArtifactStore();
      const expected = { sha256: row.artifact_sha256 ?? "", bytes: Number(row.artifact_bytes) };
      if (!await matchesAuctionLotArtifact(store, { tenantId, ref: row.artifact_ref }, expected)) {
        throw new Error("artifact_verification_failed");
      }
      const message = buildLotMail({
        from: row.sender_email, to: row.recipient_email, cc: row.cc_emails, subject: row.subject,
        text: `O lote está disponível por 7 dias.\nDownload: ${links.base}/portal/v1/auctioneer/links/${links.download}\nConfirmação: ${links.base}/portal/v1/auctioneer/links/${links.confirm}`,
      });
      // A reserva deve estar durável antes da chamada externa. Uma resposta incerta exige conferência.
      if (reserveDelivery && !await reserveDelivery(tenantId, job.id, row.dispatch_id, attemptId)) return;
      accepted = await mailer.send(message);
      if (!accepted?.messageId?.trim()) throw new Error("lot_send_missing_provider_receipt");
    } catch (error) {
      if (!managed && job.attempts + 1 >= job.maxAttempts) {
        await markOutcome(prisma, tenantId, row, { errorCode: error instanceof Error ? error.message.slice(0, 80) : "mail_failed" });
      }
      throw error;
    }
    if (await markOutcome(prisma, tenantId, row, accepted, managed)) {
      await dependencies.handOver?.({ tenantId, attemptId, dispatchId: row.dispatch_id });
    }
  };
}
