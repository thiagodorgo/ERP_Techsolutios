import type { UploadVerification } from "../../evidence/upload-gate.js";
import { verifyLegacyMediaBuffer, type LegacyMediaVerification } from "./verify.js";
import { LegacyMediaIngestError } from "./ingest-error.js";
import { isLegacyPaymentCredential, sanitizeLegacyCardRow } from "../card-sanitizer.js";
import type {
  HistoricalAttachmentOrigin,
  HistoricalAttachmentPlacementSeed,
} from "../../legacy-archive/historical-attachment-origin.js";

export { LegacyMediaIngestError } from "./ingest-error.js";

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
    /**
     * R6: chave de IDENTIDADE da peça (`legacyAttachmentObjectKey`). Obrigatória nos caminhos de peça M02 (o
     * guard G3 impede chamar sem ela); o adaptador devolve a MESMA chave e cria só se ausente.
     */
    readonly objectKey?: string;
  }): Promise<StoredLegacyMedia>;
  storeEncrypted(input: {
    readonly tenantId: string;
    readonly importBatchId: string;
    readonly plaintext: Buffer;
  }): Promise<StoredLegacyMedia & { readonly checksumSha256: string; readonly sizeBytes: number }>;
}

export interface LegacyMediaPersistence {
  /**
   * R6/E7: confirma em transação curta a linha única da peça (chave, hash esperado, tamanho, tipo, colocação)
   * ANTES de qualquer E/S de armazenamento. Não segura transação SQL aberta sobre I/O externo.
   */
  reservePendingPiece?(input: {
    readonly tenantId: string;
    readonly origin: HistoricalAttachmentOrigin;
    readonly objectKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: number;
    readonly contentType: string;
    readonly placement: HistoricalAttachmentPlacementSeed;
    readonly importBatchId: string;
    readonly manifestRef?: string | null;
    readonly actorUserId?: string | null;
  }): Promise<{ readonly id: string; readonly status: "pending_ingestion" | "stored"; readonly storageKey: string; readonly checksumSha256: string }>;
  /** R6/E7: reabre transação curta, trava a mesma linha por origem, confere chave/hash e marca `stored` ou devolve `replayed`. */
  markPieceStored?(input: {
    readonly tenantId: string;
    readonly origin: HistoricalAttachmentOrigin;
    readonly objectKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: number;
    readonly contentType: string;
    readonly storageProvider: "local" | "s3";
    readonly kind: string;
    readonly integrityVerifiedAt: Date;
    readonly contentCheckApprovedAt: Date;
    readonly manifestRef?: string | null;
    readonly importBatchId?: string | null;
    readonly actorUserId?: string | null;
  }): Promise<"stored" | "replayed">;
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
    if (isLegacyPaymentCredential(input.sourceTable, input.sourceColumn)) {
      throw new LegacyMediaIngestError("legacy_card_carrier_not_attachable");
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
    if (isLegacyPaymentCredential(input.sourceTable, input.sourceColumn)) {
      throw new LegacyMediaIngestError("legacy_card_carrier_not_attachable");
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
    const { wh_resposta: body } = sanitizeLegacyCardRow({ wh_resposta: input.body }, "webhook");
    if (typeof body !== "string") throw new LegacyMediaIngestError("legacy_webhook_body_invalid");
    const stored = await this.objects.storeEncrypted({
      tenantId: input.tenantId,
      importBatchId: input.importBatchId,
      plaintext: Buffer.from(body, "utf8"),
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
