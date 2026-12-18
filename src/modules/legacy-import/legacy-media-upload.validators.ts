// B-GRV-MIGRACAO-MIDIA — validação das entradas das 5 rotas do envio da virada. Allowlist fechada de campos: o corpo
// nunca aceita `tenant_id`, bucket, chave nem id do multipart (Emenda 2, item 2). Erro = motivo controlado.

import {
  LEGACY_MEDIA_UPLOAD_MAX_PARTS,
  LEGACY_MEDIA_UPLOAD_MAX_SIZE_BYTES,
  LegacyMediaUploadError,
  type CompleteLegacyMediaUploadPart,
  type ReserveLegacyMediaUploadInput,
} from "./legacy-media-upload.types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
// Checksum de parte no formato que a AWS usa (SHA-256 em base64: 32 bytes → 44 caracteres).
const SHA256_BASE64 = /^[A-Za-z0-9+/]{43}=$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const ETAG = /^"?[A-Za-z0-9-]{1,128}"?$/;

const RESERVE_KEYS = ["upload_id", "client_action_id", "import_batch_id", "expected_size_bytes", "expected_sha256", "content_type"] as const;
const PRESIGN_KEYS = ["checksum_sha256"] as const;
const COMPLETE_KEYS = ["parts"] as const;
const PART_KEYS = ["part_number", "etag", "checksum_sha256"] as const;

export function isUploadUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function parseUploadId(value: string): string {
  if (!isUploadUuid(value)) throw new LegacyMediaUploadError(400, "upload_id_invalid");
  return value;
}

export function parsePartNumber(value: string): number {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) throw new LegacyMediaUploadError(400, "part_number_invalid");
  const partNumber = Number(value);
  if (partNumber > LEGACY_MEDIA_UPLOAD_MAX_PARTS) throw new LegacyMediaUploadError(400, "part_number_invalid");
  return partNumber;
}

function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new LegacyMediaUploadError(400, "body_invalid");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) throw new LegacyMediaUploadError(400, "body_invalid");
  return record;
}

export function parseReserveBody(body: unknown): ReserveLegacyMediaUploadInput {
  const record = exactObject(body, RESERVE_KEYS);
  const size = record.expected_size_bytes;
  if (
    !isUploadUuid(record.upload_id) ||
    !isUploadUuid(record.client_action_id) ||
    !isUploadUuid(record.import_batch_id) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > LEGACY_MEDIA_UPLOAD_MAX_SIZE_BYTES ||
    typeof record.expected_sha256 !== "string" ||
    !SHA256_HEX.test(record.expected_sha256) ||
    typeof record.content_type !== "string" ||
    !CONTENT_TYPE.test(record.content_type)
  ) {
    throw new LegacyMediaUploadError(400, "body_invalid");
  }
  return {
    uploadId: record.upload_id,
    clientActionId: record.client_action_id,
    importBatchId: record.import_batch_id,
    expectedSizeBytes: size,
    expectedSha256: record.expected_sha256,
    contentType: record.content_type,
  };
}

export function parsePresignBody(body: unknown): { readonly checksumSha256: string } {
  const record = exactObject(body ?? {}, PRESIGN_KEYS);
  if (typeof record.checksum_sha256 !== "string" || !SHA256_BASE64.test(record.checksum_sha256)) {
    throw new LegacyMediaUploadError(400, "body_invalid");
  }
  return { checksumSha256: record.checksum_sha256 };
}

/** Lista de partes da conclusão: não vazia, crescente, sem duplicata, part number 1..10000, ETag e checksum válidos. */
export function parseCompleteBody(body: unknown): readonly CompleteLegacyMediaUploadPart[] {
  const record = exactObject(body, COMPLETE_KEYS);
  if (!Array.isArray(record.parts) || record.parts.length === 0 || record.parts.length > LEGACY_MEDIA_UPLOAD_MAX_PARTS) {
    throw new LegacyMediaUploadError(400, "parts_invalid");
  }
  const parts: CompleteLegacyMediaUploadPart[] = [];
  let previous = 0;
  for (const raw of record.parts) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new LegacyMediaUploadError(400, "parts_invalid");
    const part = raw as Record<string, unknown>;
    if (Object.keys(part).some((key) => !(PART_KEYS as readonly string[]).includes(key))) {
      throw new LegacyMediaUploadError(400, "parts_invalid");
    }
    const partNumber = part.part_number;
    if (
      typeof partNumber !== "number" ||
      !Number.isSafeInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > LEGACY_MEDIA_UPLOAD_MAX_PARTS ||
      partNumber <= previous ||
      typeof part.etag !== "string" ||
      !ETAG.test(part.etag) ||
      typeof part.checksum_sha256 !== "string" ||
      !SHA256_BASE64.test(part.checksum_sha256)
    ) {
      throw new LegacyMediaUploadError(400, "parts_invalid");
    }
    previous = partNumber;
    parts.push({ partNumber, etag: part.etag, checksumSha256: part.checksum_sha256 });
  }
  return parts;
}
