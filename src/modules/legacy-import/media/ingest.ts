import type { Prisma } from "@prisma/client";

import type { UploadVerification } from "../../evidence/upload-gate.js";
import { verifyLegacyMediaBuffer, type LegacyMediaVerification } from "./verify.js";

export type LegacyMediaKind = "photo" | "signature" | "pdf" | "dfe_link" | "message_body" | "webhook_body";

export type StoredLegacyMedia = {
  readonly storageProvider: "local" | "s3";
  readonly storageKey: string;
};

export interface LegacyMediaObjectStore {
  storeVerified(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly buffer: Buffer;
    readonly checksumSha256: string;
    readonly sizeBytes: number;
    readonly mimeType: string;
    readonly verification: UploadVerification;
  }): Promise<StoredLegacyMedia>;
  storeEncrypted(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly plaintext: Buffer;
  }): Promise<StoredLegacyMedia & { readonly checksumSha256: string; readonly sizeBytes: number }>;
}

export interface LegacyMediaPersistence {
  storeAttachment(input: {
    readonly tenantId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: LegacyMediaKind;
    readonly storageProvider: "local" | "s3";
    readonly storageKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: bigint;
    readonly status: "stored";
    readonly manifestRef: string;
    readonly importBatchId: string;
    readonly integrityVerifiedAt: Date;
    readonly contentCheckApprovedAt: Date;
  }): Promise<{ readonly id: string }>;
  storePendingSignature?(input: {
    readonly tenantId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: "photo" | "signature";
    readonly storageProvider: "local" | "s3";
    readonly storageKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: bigint;
    readonly manifestRef: string;
    readonly importBatchId: string;
    readonly integrityVerifiedAt: Date;
    readonly contentCheckApprovedAt: Date;
    readonly actorUserId?: string | null;
  }): Promise<{ readonly id: string; readonly replayed: boolean }>;
}

type Verifier = (input: { readonly tenantId: string; readonly evidenceId: string; readonly buffer: Buffer }) => Promise<LegacyMediaVerification>;

export class LegacyMediaIngestor {
  constructor(
    private readonly objects: LegacyMediaObjectStore,
    private readonly persistence: LegacyMediaPersistence,
    private readonly verify: Verifier = verifyLegacyMediaBuffer,
  ) {}

  async ingestBase64(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: Extract<LegacyMediaKind, "photo" | "signature">;
    readonly base64: string;
    readonly manifestRef: string;
  }): Promise<LegacyMediaPublicReference> {
    const buffer = decodeBase64Strict(input.base64);
    const verified = await this.verify({ tenantId: input.tenantId, evidenceId: input.manifestRef, buffer });
    const stored = await this.objects.storeVerified({
      tenantId: input.tenantId,
      importBatchId: input.importBatchId,
      buffer,
      checksumSha256: verified.checksumSha256,
      sizeBytes: verified.sizeBytes,
      mimeType: verified.mimeType,
      verification: verified.storageVerification,
    });
    const attachment = await this.persistence.storeAttachment({
      tenantId: input.tenantId,
      historicalRecordId: input.historicalRecordId,
      sourceTable: input.sourceTable,
      sourceColumn: input.sourceColumn,
      kind: input.kind,
      storageProvider: stored.storageProvider,
      storageKey: stored.storageKey,
      checksumSha256: verified.checksumSha256,
      sizeBytes: BigInt(verified.sizeBytes),
      status: "stored",
      manifestRef: input.manifestRef,
      importBatchId: input.importBatchId,
      integrityVerifiedAt: verified.integrityVerifiedAt,
      contentCheckApprovedAt: verified.contentCheckApprovedAt,
    });
    return { attachment_id: attachment.id, kind: input.kind, availability: "disponivel" };
  }

  async ingestPendingSignature(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: Extract<LegacyMediaKind, "photo" | "signature">;
    readonly base64: string;
    readonly manifestRef: string;
    readonly actorUserId?: string | null;
  }): Promise<LegacyMediaPublicReference> {
    if (!this.persistence.storePendingSignature) {
      throw new LegacyMediaIngestError("pending_persistence_unavailable");
    }
    const buffer = decodeBase64Strict(input.base64);
    const verified = await this.verify({ tenantId: input.tenantId, evidenceId: input.manifestRef, buffer });
    const stored = await this.objects.storeVerified({
      tenantId: input.tenantId,
      importBatchId: input.importBatchId,
      buffer,
      checksumSha256: verified.checksumSha256,
      sizeBytes: verified.sizeBytes,
      mimeType: verified.mimeType,
      verification: verified.storageVerification,
    });
    const attachment = await this.persistence.storePendingSignature({
      tenantId: input.tenantId,
      historicalRecordId: input.historicalRecordId,
      sourceTable: input.sourceTable,
      sourceColumn: input.sourceColumn,
      kind: input.kind,
      storageProvider: stored.storageProvider,
      storageKey: stored.storageKey,
      checksumSha256: verified.checksumSha256,
      sizeBytes: BigInt(verified.sizeBytes),
      manifestRef: input.manifestRef,
      importBatchId: input.importBatchId,
      integrityVerifiedAt: verified.integrityVerifiedAt,
      contentCheckApprovedAt: verified.contentCheckApprovedAt,
      actorUserId: input.actorUserId ?? null,
    });
    return { attachment_id: attachment.id, kind: input.kind, availability: "disponivel" };
  }

  async archiveWebhookBody(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly historicalRecordId: string;
    readonly body: string;
    readonly manifestRef: string;
  }): Promise<LegacyMediaPublicReference> {
    const stored = await this.objects.storeEncrypted({
      tenantId: input.tenantId,
      importBatchId: input.importBatchId,
      plaintext: Buffer.from(input.body, "utf8"),
    });
    const attachment = await this.persistence.storeAttachment({
      tenantId: input.tenantId,
      historicalRecordId: input.historicalRecordId,
      sourceTable: "webhook",
      sourceColumn: "wh_resposta",
      kind: "webhook_body",
      storageProvider: stored.storageProvider,
      storageKey: stored.storageKey,
      checksumSha256: stored.checksumSha256,
      sizeBytes: BigInt(stored.sizeBytes),
      status: "stored",
      manifestRef: input.manifestRef,
      importBatchId: input.importBatchId,
      integrityVerifiedAt: new Date(),
      contentCheckApprovedAt: new Date(),
    });
    return { attachment_id: attachment.id, kind: "webhook_body", availability: "disponivel" };
  }
}

export type LegacyMediaPublicReference = {
  readonly attachment_id: string;
  readonly kind: LegacyMediaKind;
  readonly availability: "disponivel" | "indisponivel";
};

function decodeBase64Strict(value: string): Buffer {
  const normalized = value.trim();
  if (!normalized || normalized.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new LegacyMediaIngestError("base64_invalid");
  }
  const buffer = Buffer.from(normalized, "base64");
  if (buffer.toString("base64") !== normalized) throw new LegacyMediaIngestError("base64_invalid");
  return buffer;
}

export class LegacyMediaIngestError extends Error {
  constructor(readonly reason: string) {
    super(`legacy_media_ingest_failed:${reason}`);
    this.name = "LegacyMediaIngestError";
  }
}

export async function persistPendingSignatureOnTx(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: "photo" | "signature";
    readonly storageProvider: "local" | "s3";
    readonly storageKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: bigint;
    readonly manifestRef: string;
    readonly importBatchId: string;
    readonly integrityVerifiedAt: Date;
    readonly contentCheckApprovedAt: Date;
    readonly actorUserId?: string | null;
  },
): Promise<{ readonly id: string; readonly replayed: boolean }> {
  const existing = await tx.historicalAttachment.findFirst({
    where: {
      tenant_id: input.tenantId,
      historical_record_id: input.historicalRecordId,
      source_table: input.sourceTable,
      source_column: input.sourceColumn,
    },
  });
  if (existing !== null) {
    if (existing.status === "stored") {
      if (existing.checksum_sha256 === input.checksumSha256) return { id: existing.id, replayed: true };
      throw new LegacyMediaIngestError("source_record_changed");
    }
    const updated = await tx.historicalAttachment.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: existing.id } },
      data: {
        kind: input.kind,
        status: "stored",
        storage_provider: input.storageProvider,
        storage_key: input.storageKey,
        checksum_sha256: input.checksumSha256,
        size_bytes: input.sizeBytes,
        manifest_ref: input.manifestRef,
        import_batch_id: input.importBatchId,
        integrity_verified_at: input.integrityVerifiedAt,
        content_check_approved_at: input.contentCheckApprovedAt,
        updated_by: input.actorUserId ?? null,
      },
    });
    return { id: updated.id, replayed: false };
  }
  const created = await tx.historicalAttachment.create({
    data: {
      tenant_id: input.tenantId,
      historical_record_id: input.historicalRecordId,
      source_table: input.sourceTable,
      source_column: input.sourceColumn,
      kind: input.kind,
      status: "stored",
      storage_provider: input.storageProvider,
      storage_key: input.storageKey,
      checksum_sha256: input.checksumSha256,
      size_bytes: input.sizeBytes,
      manifest_ref: input.manifestRef,
      import_batch_id: input.importBatchId,
      integrity_verified_at: input.integrityVerifiedAt,
      content_check_approved_at: input.contentCheckApprovedAt,
      created_by: input.actorUserId ?? null,
      updated_by: input.actorUserId ?? null,
    },
  });
  return { id: created.id, replayed: false };
}