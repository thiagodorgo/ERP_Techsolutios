// B-GRV-MIGRACAO-MIDIA (B-GRV-M14-01C, F4) — envio da virada por link temporário multipart, direto no armazenamento
// privado. Tipos de domínio, estados fechados, prazos nomeados e o erro controlado do envio.
// Decisões do dono: decisoes-dono.md:1728 e :1742; §25 = B (:726, guardar indefinidamente);
// D-DONO-1812-RESPOSTAS-MANHA itens 15 (link de parte = 1 hora) e 16 (envio parado abandonado em 7 dias).

export const LEGACY_MEDIA_UPLOAD_PERMISSION = "legacy_import:media_upload" as const;

export const LEGACY_MEDIA_UPLOAD_STATUSES = [
  "initiating",
  "uploading",
  "verifying",
  "ready",
  "failed",
  "aborted",
  "expired",
] as const;
export type LegacyMediaUploadStatus = (typeof LEGACY_MEDIA_UPLOAD_STATUSES)[number];

const FINAL_UPLOAD_STATUSES: ReadonlySet<LegacyMediaUploadStatus> = new Set(["ready", "failed", "aborted", "expired"]);

/** Estado final: nada mais muda a linha, e nenhum caminho apaga a linha nem o objeto. */
export function isFinalUploadStatus(status: LegacyMediaUploadStatus): boolean {
  return FINAL_UPLOAD_STATUSES.has(status);
}

/** Item 16 do dono (18/12): envio parado é abandonado 7 dias depois da reserva. Literal único. */
export const LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** Limite de tamanho do arquivo da virada (até 5 GiB, pendencias-migracao.md:410). */
export const LEGACY_MEDIA_UPLOAD_MAX_SIZE_BYTES = 5 * 1024 * 1024 * 1024;
/** Limite de partes do multipart da AWS. */
export const LEGACY_MEDIA_UPLOAD_MAX_PARTS = 10_000;

export type LegacyMediaUploadPart = {
  readonly partNumber: number;
  readonly etag: string;
  readonly checksumSha256: string;
  readonly sizeBytes: number | null;
};

export type LegacyMediaUploadRow = {
  readonly uploadId: string;
  readonly tenantId: string;
  readonly clientActionId: string;
  readonly importBatchId: string;
  readonly storageUploadId: string | null;
  readonly storageKey: string;
  readonly expectedSizeBytes: number;
  readonly expectedSha256: string;
  readonly contentType: string;
  readonly status: LegacyMediaUploadStatus;
  readonly completedParts: readonly LegacyMediaUploadPart[];
  readonly expiresAt: Date;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ReserveLegacyMediaUploadInput = {
  readonly uploadId: string;
  readonly clientActionId: string;
  readonly importBatchId: string;
  readonly expectedSizeBytes: number;
  readonly expectedSha256: string;
  readonly contentType: string;
};

export type CompleteLegacyMediaUploadPart = {
  readonly partNumber: number;
  readonly etag: string;
  readonly checksumSha256: string;
};

export type ManifestTransfer = {
  readonly kind: "database" | "media";
  readonly uploadId: string;
  readonly sizeBytes: number;
  readonly sha256: string;
};

/** DTO privado: allowlist positiva (CA-06). Nunca bucket, chave, id do multipart, tenant nem client_action_id. */
export type LegacyMediaUploadDto = {
  readonly uploadId: string;
  readonly status: LegacyMediaUploadStatus;
  readonly expiresAt: string;
  readonly completedParts: readonly LegacyMediaUploadPart[];
  readonly expectedSizeBytes: number;
  readonly completedAt: string | null;
};

export type LegacyMediaUploadPresignDto = {
  readonly uploadId: string;
  readonly status: LegacyMediaUploadStatus;
  readonly partNumber: number;
  readonly url: string;
  readonly expiresAt: string;
};

export const LEGACY_MEDIA_UPLOAD_REASONS = [
  "upload_id_invalid",
  "part_number_invalid",
  "body_invalid",
  "upload_not_found",
  "upload_action_conflict",
  "upload_final",
  "upload_not_open",
  "upload_verifying",
  "upload_expired",
  "parts_invalid",
  "sha256_mismatch",
  "size_mismatch",
  "storage_unavailable",
  "upload_storage_unconfigured",
  "transfer_not_ready",
  "transfer_mismatch",
  "permission_required",
] as const;
export type LegacyMediaUploadReason = (typeof LEGACY_MEDIA_UPLOAD_REASONS)[number];

const MESSAGES: Record<LegacyMediaUploadReason, string> = {
  upload_id_invalid: "O identificador do envio é inválido.",
  part_number_invalid: "O número da parte é inválido.",
  body_invalid: "O pedido do envio é inválido.",
  upload_not_found: "Envio não encontrado.",
  upload_action_conflict: "Este envio já foi reservado com outro conteúdo.",
  upload_final: "O envio já terminou e não pode mudar.",
  upload_not_open: "O envio não está aberto para receber partes.",
  upload_verifying: "O envio está em conferência; tente de novo em instantes.",
  upload_expired: "O envio ficou parado além do prazo e foi abandonado.",
  parts_invalid: "A lista de partes é inválida.",
  sha256_mismatch: "O arquivo recebido não confere com o resumo declarado.",
  size_mismatch: "O arquivo recebido não confere com o tamanho declarado.",
  storage_unavailable: "O armazenamento não respondeu; tente de novo.",
  upload_storage_unconfigured: "O armazenamento do envio ainda não está configurado.",
  transfer_not_ready: "Há transferência declarada que ainda não chegou ou não foi conferida.",
  transfer_mismatch: "Há transferência declarada que não confere com o manifesto.",
  permission_required: "Permissão de envio da virada é obrigatória.",
};

/** Erro controlado: só código, status e motivo da lista fechada; nunca mensagem de SDK, URL ou chave. */
export class LegacyMediaUploadError extends Error {
  readonly code = "LEGACY_MEDIA_UPLOAD_ERROR";
  constructor(readonly statusCode: number, readonly reason: LegacyMediaUploadReason) {
    super(MESSAGES[reason]);
    this.name = "LegacyMediaUploadError";
  }
}

/** Única porta de saída da linha para a resposta: allowlist positiva (CA-06, Emenda 2 item 8). */
export function toPrivateUploadDto(row: LegacyMediaUploadRow): LegacyMediaUploadDto {
  return {
    uploadId: row.uploadId,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    completedParts: row.completedParts.map((part) => ({
      partNumber: part.partNumber,
      etag: part.etag,
      checksumSha256: part.checksumSha256,
      sizeBytes: part.sizeBytes,
    })),
    expectedSizeBytes: row.expectedSizeBytes,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}
