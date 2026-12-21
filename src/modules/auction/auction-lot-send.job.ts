import type { PrismaClient } from "@prisma/client";
import { S3Client } from "@aws-sdk/client-s3";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import type { JobEnvelope, JobPayload } from "../../infra/jobs/job.types.js";
import { resolveStoredAttachmentDownload } from "../attachments/attachment.storage.js";
import { standardizePhoto } from "../owner-portal/photo-standardizer.js";
import {
  LocalAuctionLotArtifactStore,
  S3AuctionLotArtifactStore,
  type AuctionLotArtifact,
  type AuctionLotArtifactStore,
} from "./auction-lot-artifact-store.js";
import { issueLotLink, LOT_LINK_TTL_MS } from "./auction-lot-link.js";
import { buildLotMail, DisabledAuctionLotMailer } from "./auction-lot-mailer.js";
import { buildLotPackage, type LotPackageSnapshot } from "./auction-lot-package.js";

export async function assertPreparedArtifact(
  store: AuctionLotArtifactStore,
  artifact: AuctionLotArtifact,
  expectedBytes: number,
): Promise<void> {
  const head = await store.head(artifact);
  if (head.bytes !== expectedBytes) throw new Error("artifact_verification_failed");
}

type PrepareRow = {
  dispatch_id: string; version: number; event_public_id: string; lot_id: string;
  lot_number: string | null; vehicle_brand: string | null; vehicle_model: string | null;
  vehicle_color: string | null; vehicle_year: number | null; photo_refs: string[];
};

async function loadPrepareSnapshot(client: PrismaClient, tenantId: string, dispatchId: string): Promise<{
  version: number; snapshot: LotPackageSnapshot;
}> {
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<PrepareRow[]>`
      SELECT d.id::text AS dispatch_id,d.version,e.id::text AS event_public_id,l.id::text AS lot_id,l.lot_number,
             p.vehicle_brand,p.vehicle_model,p.vehicle_color,p.vehicle_year,
             coalesce(array_agg(a.id::text ORDER BY a.created_at) FILTER (WHERE a.id IS NOT NULL),'{}') AS photo_refs
        FROM auction_lot_dispatches d
        JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
        JOIN auction_lot_dispatch_items i ON i.tenant_id=d.tenant_id AND i.dispatch_id=d.id
        JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
        JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
        LEFT JOIN impound_intake_inspections ins ON ins.tenant_id=p.tenant_id AND ins.process_id=p.id
        LEFT JOIN attachments a ON a.tenant_id=p.tenant_id AND a.entity_type='impound_intake_inspection'
          AND a.entity_id=ins.id AND a.status='stored' AND a.deleted_at IS NULL
       WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND d.status='PREPARING'
       GROUP BY d.id,d.version,e.id,l.id,l.lot_number,p.vehicle_brand,p.vehicle_model,p.vehicle_color,p.vehicle_year
       ORDER BY coalesce(l.lot_number,''),l.id
    `;
    if (!rows[0]) throw new Error("lot_prepare_unavailable");
    return {
      version: rows[0].version,
      snapshot: {
        eventPublicId: rows[0].event_public_id,
        vehicles: rows.map((row) => ({
          publicId: row.lot_id.replaceAll("-", "").slice(0, 8),
          data: {
            lotNumber: row.lot_number,
            brand: row.vehicle_brand,
            model: row.vehicle_model,
            color: row.vehicle_color,
            year: row.vehicle_year,
          },
          photoRefs: row.photo_refs,
        })),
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
  return (await standardizePhoto(Buffer.concat(chunks), {
    policyVersion: "auction-photo-1600-v1", maxLongestSide: 1600, jpegQuality: 80, watermark: false,
  })).bytes;
}

function createDefaultArtifactStore(): AuctionLotArtifactStore {
  if (env.CHECKLIST_STORAGE_PROVIDER === "s3") {
    const credentials = env.CHECKLIST_STORAGE_S3_ACCESS_KEY_ID && env.CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY
      ? { accessKeyId: env.CHECKLIST_STORAGE_S3_ACCESS_KEY_ID, secretAccessKey: env.CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY }
      : undefined;
    const client = new S3Client({
      region: env.CHECKLIST_STORAGE_S3_REGION,
      endpoint: env.CHECKLIST_STORAGE_S3_ENDPOINT || undefined,
      forcePathStyle: env.CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE,
      credentials,
    });
    return new S3AuctionLotArtifactStore(
      client,
      env.CHECKLIST_STORAGE_S3_BUCKET,
      `${env.CHECKLIST_STORAGE_S3_PREFIX}/${env.AUCTION_LOT_ARTIFACT_PREFIX}`,
    );
  }
  return new LocalAuctionLotArtifactStore(path.resolve(env.CHECKLIST_STORAGE_LOCAL_DIR, env.AUCTION_LOT_ARTIFACT_PREFIX));
}

export function createAuctionLotDispatchPrepareJobHandler(dependencies?: {
  client: PrismaClient; store: AuctionLotArtifactStore;
}) {
  return async (payload: JobPayload, job: JobEnvelope): Promise<void> => {
    const tenantId = job.tenantId;
    const dispatchId = typeof payload.dispatch_id === "string" ? payload.dispatch_id : "";
    if (!tenantId || !dispatchId) throw new Error("lot_prepare_job_context_required");
    const client = dependencies?.client ?? (await import("../../database/prisma.js")).prisma;
    const store = dependencies?.store ?? createDefaultArtifactStore();
    if (env.NODE_ENV === "production") await store.assertPermanentRetention({ prefix: tenantId });
    const { version, snapshot } = await loadPrepareSnapshot(client, tenantId, dispatchId);
    const stagingRoot = path.resolve(env.CHECKLIST_STORAGE_LOCAL_DIR, ".auction-lot-staging");
    await mkdir(stagingRoot, { recursive: true });
    const tempDirectory = await mkdtemp(path.join(stagingRoot, "package-"));
    const filePath = path.join(tempDirectory, "package.zip");
    try {
      const result = await buildLotPackage(snapshot, (ref) => readAndStandardizePhoto(client, tenantId, ref), createWriteStream(filePath, { flags: "wx" }));
      const artifact = await store.put({ tenantId, dispatchId, version, filePath, sha256: result.sha256, bytes: result.bytes });
      await assertPreparedArtifact(store, { tenantId, ref: artifact.ref }, result.bytes);
      await withTenantRls(client, tenantId, async (tx) => {
        const changed = await tx.$executeRaw`
          UPDATE auction_lot_dispatches
             SET status='READY',artifact_ref=${artifact.ref},artifact_sha256=${result.sha256},artifact_bytes=${result.bytes},ready_at=now(),updated_at=now()
           WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid AND status='PREPARING'
        `;
        if (changed !== 1) throw new Error("lot_prepare_state_changed");
      });
    } finally {
      await rm(tempDirectory, { recursive: true, force: true });
    }
  };
}

type SendRow = {
  dispatch_id: string; recipient_email: string; artifact_ref: string; attempt_id: string;
  sender_email: string; cc_emails: string[]; subject: string;
  download_id: string; download_hash: string; download_expires_at: Date;
  confirm_id: string; confirm_hash: string; confirm_expires_at: Date;
};

async function loadSend(client: PrismaClient, tenantId: string, attemptId: string): Promise<SendRow> {
  return withTenantRls(client, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<SendRow[]>`
      SELECT d.id::text AS dispatch_id,d.recipient_email,d.artifact_ref,a.id::text AS attempt_id,
             a.sender_email,a.cc_emails,a.subject,
             dt.id::text AS download_id,dt.token_hash AS download_hash,dt.expires_at AS download_expires_at,
             ct.id::text AS confirm_id,ct.token_hash AS confirm_hash,ct.expires_at AS confirm_expires_at
        FROM auction_lot_dispatch_attempts a
        JOIN auction_lot_dispatches d ON d.tenant_id=a.tenant_id AND d.id=a.dispatch_id
        JOIN auction_lot_dispatch_tokens dt ON dt.tenant_id=a.tenant_id AND dt.attempt_id=a.id AND dt.kind='DOWNLOAD'
        JOIN auction_lot_dispatch_tokens ct ON ct.tenant_id=a.tenant_id AND ct.attempt_id=a.id AND ct.kind='CONFIRM'
       WHERE a.tenant_id=${tenantId}::uuid AND a.id=${attemptId}::uuid AND a.status='PENDING'
    `;
    if (!rows[0] || !rows[0].artifact_ref || !rows[0].sender_email || !rows[0].subject) throw new Error("lot_send_unavailable");
    return rows[0];
  });
}

async function markOutcome(client: PrismaClient, tenantId: string, row: SendRow, outcome: { messageId?: string; errorCode?: string }): Promise<void> {
  await withTenantRls(client, tenantId, async (tx) => {
    if (outcome.messageId) {
      await tx.$executeRaw`UPDATE auction_lot_dispatch_attempts SET status='SENT',message_id=${outcome.messageId},completed_at=now() WHERE tenant_id=${tenantId}::uuid AND id=${row.attempt_id}::uuid AND status='PENDING'`;
      await tx.$executeRaw`UPDATE auction_lot_dispatches SET status='SENT',updated_at=now() WHERE tenant_id=${tenantId}::uuid AND id=${row.dispatch_id}::uuid`;
    } else {
      await tx.$executeRaw`UPDATE auction_lot_dispatch_attempts SET status='FAILED',error_code=${outcome.errorCode ?? "mail_failed"},completed_at=now() WHERE tenant_id=${tenantId}::uuid AND id=${row.attempt_id}::uuid AND status='PENDING'`;
      await tx.$executeRaw`UPDATE auction_lot_dispatch_tokens SET revoked_at=now() WHERE tenant_id=${tenantId}::uuid AND attempt_id=${row.attempt_id}::uuid AND revoked_at IS NULL`;
      await tx.$executeRaw`UPDATE auction_lot_dispatches SET status='FAILED',updated_at=now() WHERE tenant_id=${tenantId}::uuid AND id=${row.dispatch_id}::uuid`;
    }
  });
}

export function createAuctionLotDispatchSendJobHandler(dependencies?: {
  client: PrismaClient;
  mailer: { send(message: ReturnType<typeof buildLotMail>): Promise<{ messageId: string }> };
}) {
  return async (payload: JobPayload, job: JobEnvelope): Promise<void> => {
    const tenantId = job.tenantId;
    const attemptId = typeof payload.attempt_id === "string" ? payload.attempt_id : "";
    if (!tenantId || !attemptId) throw new Error("lot_send_job_context_required");
    const prisma = dependencies?.client ?? (await import("../../database/prisma.js")).prisma;
    const row = await loadSend(prisma, tenantId, attemptId);
    const download = await issueLotLink({ tenantId, tokenId: row.download_id, kind: "DOWNLOAD", now: new Date(row.download_expires_at.getTime() - LOT_LINK_TTL_MS) });
    const confirm = await issueLotLink({ tenantId, tokenId: row.confirm_id, kind: "CONFIRM", now: new Date(row.confirm_expires_at.getTime() - LOT_LINK_TTL_MS) });
    if (download.nonceHash !== row.download_hash || confirm.nonceHash !== row.confirm_hash) throw new Error("lot_link_hash_mismatch");
    const base = (env.PORTAL_CORS_ORIGINS[0] ?? "").replace(/\/$/, "");
    const message = buildLotMail({
      from: row.sender_email, to: row.recipient_email, cc: row.cc_emails, subject: row.subject,
      text: `O lote está disponível por 7 dias.\nDownload: ${base}/portal/v1/auctioneer/links/${download.envelope}\nConfirmação: ${base}/portal/v1/auctioneer/links/${confirm.envelope}`,
    });
    const mailer = dependencies?.mailer ?? new DisabledAuctionLotMailer();
    try {
      const accepted = await mailer.send(message);
      await markOutcome(prisma, tenantId, row, accepted);
    } catch (error) {
      await markOutcome(prisma, tenantId, row, { errorCode: error instanceof Error ? error.message.slice(0, 80) : "mail_failed" });
      throw error;
    }
  };
}
