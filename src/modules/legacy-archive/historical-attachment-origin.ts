// B-LEG-M02-15b-fix (PR-1, R5/R6) — a ÚNICA porta de escrita em `historical_attachments`.
// Uma peça = UMA linha, pela identidade natural (organização, sistema, tabela, chave da linha legada, coluna, papel)
// e, quando presente, pela variante (B-LEG-M14-01C F3, Emenda B): `variant` não nula casa no índice único de 7 colunas
// `historical_attachments_origin_piece_key`; legado (`variant` NULL) casa no índice parcial `WHERE "variant" IS NULL`.
// Toda escrita do caminho M02 e do M14 entra por aqui: `INSERT ... ON CONFLICT` bifurcado por variante +
// `SELECT ... FOR UPDATE` pela origem (com `"variant" IS NOT DISTINCT FROM`); nulos completados por COALESCE;
// valor não nulo diferente = divergência (sem UPDATE); `stored` nunca é rebaixado nem reescrito.
// SQL parametrizado (`Prisma.sql`): nada de texto montado.

import { Prisma } from "@prisma/client";

import { type LegacyMediaVariant } from "../legacy-import/media/legacy-media-object-key.js";

export type HistoricalAttachmentPieceRole = "photo" | "signature" | "pdf" | "dfe_link" | "message_body" | "webhook_body";

export type HistoricalAttachmentOrigin = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly sourceColumn: string;
  readonly pieceRole: HistoricalAttachmentPieceRole;
  /** B-LEG-M14-01C F3 (Emenda B): `null` para a linha legada; valores fechados em `LEGACY_MEDIA_VARIANTS`. */
  readonly variant: LegacyMediaVariant | null;
};

export type HistoricalAttachmentOriginInput = {
  /** Custódia encerrada/registrada: origem lida do registro histórico, sob o mesmo tenant. */
  readonly historicalRecordId?: string | null;
  /** Custódia aberta (sem registro): sistema e chave da linha legada informados pelo importador. */
  readonly sourceSystem?: string;
  readonly sourceTable: string;
  readonly sourceKey?: string;
  readonly sourceColumn: string;
  readonly kind: string;
  /** B-LEG-M14-01C F3 (Emenda B): ausente = linha legada (`variant` NULL). */
  readonly variant?: LegacyMediaVariant | null;
};

export type HistoricalAttachmentErrorCode =
  | "historical_attachment_role_unknown"
  | "historical_attachment_role_mismatch"
  | "historical_attachment_record_not_found"
  | "historical_attachment_source_system_mismatch";

export class HistoricalAttachmentOriginError extends Error {
  constructor(readonly code: HistoricalAttachmentErrorCode) {
    super(code);
    this.name = "HistoricalAttachmentOriginError";
  }
}

const SIGNATURE_FINAL_KINDS = new Set(["legacy_base64", "signature", "photo"]);
const PIECE_ROLES: ReadonlySet<string> = new Set(["photo", "signature", "pdf", "dfe_link", "message_body", "webhook_body"]);

/** Mesma regra do catálogo de checklists (`yard-checklist.catalog.ts`): contém `assinatura` ou é `vi_ass_cliente`. */
export function isLegacySignatureColumn(column: string): boolean {
  return column.includes("assinatura") || column === "vi_ass_cliente";
}

function historicalAttachmentRoleUnknown(input: { readonly sourceTable: string; readonly sourceColumn: string; readonly kind: string }): HistoricalAttachmentOriginError {
  void input;
  return new HistoricalAttachmentOriginError("historical_attachment_role_unknown");
}

function historicalAttachmentRoleMismatch(input: { readonly sourceTable: string; readonly sourceColumn: string; readonly kind: string }): HistoricalAttachmentOriginError {
  void input;
  return new HistoricalAttachmentOriginError("historical_attachment_role_mismatch");
}

/**
 * Papel da peça (função pura). `legacy_base64` nunca é papel.
 * 1) coluna de assinatura → `signature` (kind ∈ {legacy_base64, signature, photo}; outro kind = mismatch);
 * 2) `ms_mensagem` ou o texto legado de `duvidas.dv_obs` → `message_body`;
 * 3) kind diferente de `legacy_base64` → o próprio kind; 4) o resto falha fechado.
 */
export function legacyAttachmentPieceRole(input: {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly kind: string;
}): HistoricalAttachmentPieceRole {
  if (isLegacySignatureColumn(input.sourceColumn) && !SIGNATURE_FINAL_KINDS.has(input.kind)) throw historicalAttachmentRoleMismatch(input);
  if (isLegacySignatureColumn(input.sourceColumn)) return "signature";
  if (input.sourceColumn === "ms_mensagem") return "message_body";
  if (input.sourceTable === "duvidas" && input.sourceColumn === "dv_obs" && input.kind === "legacy_base64") return "message_body";
  if (input.kind !== "legacy_base64" && PIECE_ROLES.has(input.kind)) return input.kind as HistoricalAttachmentPieceRole;
  throw historicalAttachmentRoleUnknown(input);
}

export type HistoricalAttachmentPlacementSeed = {
  readonly historicalRecordId: string | null;
  /** `undefined` = a porta não conhece o processo (M14/15a sem processo): não confere nem completa o dono. */
  readonly processId?: string | null;
  readonly stage: string | null;
  readonly position: string | null;
};

type PlacementRow = {
  readonly historical_record_id: string | null;
  readonly process_id: string | null;
  readonly stage: string | null;
  readonly position: string | null;
};

/** Diverge se a linha já tem colocação/dono e o seed traz outro valor. Nulo nunca diverge (é completado). Pura. */
export function historicalAttachmentPlacementDiverges(row: PlacementRow, seed: HistoricalAttachmentPlacementSeed): boolean {
  const stageDiverges = row.stage !== null && seed.stage !== null && row.stage !== seed.stage;
  const positionDiverges = row.position !== null && seed.position !== null && row.position !== seed.position;
  const processDiverges = row.process_id !== null && seed.processId !== undefined && row.process_id !== seed.processId;
  const recordDiverges = row.historical_record_id !== null && seed.historicalRecordId !== null && row.historical_record_id !== seed.historicalRecordId;
  return stageDiverges || positionDiverges || processDiverges || recordDiverges;
}

/** Origem da peça: lida do registro (com `historicalRecordId`) ou informada e conferida (custódia aberta). */
export async function resolveHistoricalAttachmentOrigin(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: HistoricalAttachmentOriginInput,
): Promise<HistoricalAttachmentOrigin> {
  const pieceRole = legacyAttachmentPieceRole(input);
  let sourceSystem = input.sourceSystem ?? "";
  let sourceKey = input.sourceKey ?? "";
  if (input.historicalRecordId) {
    const record = await tx.historicalRecord.findFirst({
      where: { tenant_id: tenantId, id: input.historicalRecordId },
      select: { source_system: true, source_key: true },
    });
    if (record === null) throw new HistoricalAttachmentOriginError("historical_attachment_record_not_found");
    sourceSystem = record.source_system;
    sourceKey = record.source_key;
  } else {
    if (input.sourceSystem === undefined || input.sourceKey === undefined) {
      throw new HistoricalAttachmentOriginError("historical_attachment_record_not_found");
    }
    const registered = await tx.historicalRecord.findFirst({
      where: { tenant_id: tenantId, source_table: input.sourceTable, source_key: input.sourceKey },
      select: { source_system: true },
    });
    if (registered !== null && registered.source_system !== input.sourceSystem) {
      throw new HistoricalAttachmentOriginError("historical_attachment_source_system_mismatch");
    }
    const sibling = await tx.historicalAttachment.findFirst({
      where: {
        tenant_id: tenantId,
        source_table: input.sourceTable,
        source_key: input.sourceKey,
        source_column: input.sourceColumn,
        piece_role: pieceRole,
        source_system: { not: input.sourceSystem },
      },
      select: { id: true },
    });
    if (sibling !== null) throw new HistoricalAttachmentOriginError("historical_attachment_source_system_mismatch");
  }
  return { tenantId, sourceSystem, sourceTable: input.sourceTable, sourceKey, sourceColumn: input.sourceColumn, pieceRole, variant: input.variant ?? null };
}

export type HistoricalAttachmentSeed = HistoricalAttachmentPlacementSeed & {
  /** Estado inicial se a linha nascer agora: `pending_ingestion` ou o estado não armazenado da peça. */
  readonly status: string;
  readonly kind: string;
  readonly manifestRef: string | null;
  readonly importBatchId: string | null;
  readonly actorUserId: string | null;
  readonly contentType: string | null;
  /** Reserva do PR-1: chave lógica do objeto, hash esperado e tamanho, gravados ANTES do armazenamento. */
  readonly storageProvider?: "local" | "s3" | null;
  readonly storageKey?: string | null;
  readonly checksumSha256?: string | null;
  readonly sizeBytes?: number | null;
  /** Estado de prova da peça não armazenada (hash/tamanho observados), sem chave de armazenamento. */
};

export type LockedHistoricalAttachment = {
  readonly id: string;
  readonly status: string;
  readonly kind: string;
  readonly checksumSha256: string | null;
  readonly storageKey: string | null;
  readonly sizeBytes: bigint | null;
  readonly contentType: string | null;
  readonly manifestRef: string | null;
  readonly processId: string | null;
  readonly stage: string | null;
  readonly position: string | null;
  readonly historicalRecordId: string | null;
  readonly outcome: "created" | "existing" | "placement_divergence";
};

type RawLockedRow = {
  id: string;
  status: string;
  kind: string;
  checksum_sha256: string | null;
  storage_key: string | null;
  size_bytes: bigint | null;
  content_type: string | null;
  manifest_ref: string | null;
  process_id: string | null;
  stage: string | null;
  position: string | null;
  historical_record_id: string | null;
};

function toLocked(row: RawLockedRow, outcome: LockedHistoricalAttachment["outcome"]): LockedHistoricalAttachment {
  return {
    id: row.id,
    status: row.status,
    kind: row.kind,
    checksumSha256: row.checksum_sha256,
    storageKey: row.storage_key,
    sizeBytes: row.size_bytes === null ? null : BigInt(row.size_bytes),
    contentType: row.content_type,
    manifestRef: row.manifest_ref,
    processId: row.process_id,
    stage: row.stage,
    position: row.position,
    historicalRecordId: row.historical_record_id,
    outcome,
  };
}

/**
 * Cria a linha da origem (se ausente) e a trava (`FOR UPDATE`). Nulos de dono/colocação são completados por COALESCE;
 * valor não nulo diferente do seed → `placement_divergence`, sem UPDATE. Devolve a linha travada.
 */
export async function lockHistoricalAttachmentByOrigin(
  tx: Prisma.TransactionClient,
  origin: HistoricalAttachmentOrigin,
  seed: HistoricalAttachmentSeed,
): Promise<LockedHistoricalAttachment> {
  // B-LEG-M14-01C F3 (Emenda B): bifurcação do alvo do conflito. `variant` não nula casa no índice único de 7 colunas;
  // `variant` nula (linha legada) casa no índice parcial `WHERE "variant" IS NULL`, sem nunca gerar 23505 de replay NULL.
  const inserted =
    origin.variant === null
      ? await tx.$executeRaw(Prisma.sql`
          INSERT INTO "historical_attachments" (
            "tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role", "variant",
            "historical_record_id", "process_id", "stage", "position", "content_type",
            "kind", "status", "manifest_ref", "import_batch_id", "created_by", "updated_by"
          ) VALUES (
            ${origin.tenantId}::uuid, ${origin.sourceSystem}, ${origin.sourceTable}, ${origin.sourceKey}, ${origin.sourceColumn}, ${origin.pieceRole}, NULL,
            ${seed.historicalRecordId}::uuid, ${seed.processId ?? null}::uuid, ${seed.stage}, ${seed.position}, ${seed.contentType},
            ${seed.kind}, ${seed.status}, ${seed.manifestRef}, ${seed.importBatchId}::uuid, ${seed.actorUserId}::uuid, ${seed.actorUserId}::uuid
          )
          ON CONFLICT ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role") WHERE "variant" IS NULL DO NOTHING
        `)
      : await tx.$executeRaw(Prisma.sql`
          INSERT INTO "historical_attachments" (
            "tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role", "variant",
            "historical_record_id", "process_id", "stage", "position", "content_type",
            "kind", "status", "manifest_ref", "import_batch_id", "created_by", "updated_by"
          ) VALUES (
            ${origin.tenantId}::uuid, ${origin.sourceSystem}, ${origin.sourceTable}, ${origin.sourceKey}, ${origin.sourceColumn}, ${origin.pieceRole}, ${origin.variant},
            ${seed.historicalRecordId}::uuid, ${seed.processId ?? null}::uuid, ${seed.stage}, ${seed.position}, ${seed.contentType},
            ${seed.kind}, ${seed.status}, ${seed.manifestRef}, ${seed.importBatchId}::uuid, ${seed.actorUserId}::uuid, ${seed.actorUserId}::uuid
          )
          ON CONFLICT ("tenant_id", "source_system", "source_table", "source_key", "source_column", "piece_role", "variant") DO NOTHING
        `);
  const rows = await tx.$queryRaw<RawLockedRow[]>(Prisma.sql`
    SELECT "id", "status", "kind", "checksum_sha256", "storage_key", "size_bytes", "content_type", "manifest_ref",
           "process_id", "stage", "position", "historical_record_id"
      FROM "historical_attachments"
     WHERE "tenant_id" = ${origin.tenantId}::uuid
       AND "source_system" = ${origin.sourceSystem}
       AND "source_table" = ${origin.sourceTable}
       AND "source_key" = ${origin.sourceKey}
       AND "source_column" = ${origin.sourceColumn}
       AND "piece_role" = ${origin.pieceRole}
       AND "variant" IS NOT DISTINCT FROM ${origin.variant}
       FOR UPDATE
  `);
  const row = rows[0];
  if (row === undefined) throw new HistoricalAttachmentOriginError("historical_attachment_record_not_found");
  const created = Number(inserted) === 1;
  if (historicalAttachmentPlacementDiverges(row, seed)) return toLocked(row, "placement_divergence");
  const completes =
    (row.process_id === null && seed.processId != null) ||
    (row.stage === null && seed.stage !== null) ||
    (row.position === null && seed.position !== null) ||
    (row.historical_record_id === null && seed.historicalRecordId !== null) ||
    (row.content_type === null && seed.contentType !== null);
  if (!created && completes) {
    const updated = await tx.$queryRaw<RawLockedRow[]>(Prisma.sql`
      UPDATE "historical_attachments"
         SET "historical_record_id" = COALESCE("historical_record_id", ${seed.historicalRecordId}::uuid),
             "process_id" = COALESCE("process_id", ${seed.processId ?? null}::uuid),
             "stage" = COALESCE("stage", ${seed.stage}),
             "position" = COALESCE("position", ${seed.position}),
             "content_type" = COALESCE("content_type", ${seed.contentType}),
             "updated_by" = COALESCE(${seed.actorUserId}::uuid, "updated_by"),
             "updated_at" = now()
       WHERE "tenant_id" = ${origin.tenantId}::uuid AND "id" = ${row.id}::uuid
   RETURNING "id", "status", "kind", "checksum_sha256", "storage_key", "size_bytes", "content_type", "manifest_ref",
             "process_id", "stage", "position", "historical_record_id"
    `);
    return toLocked(updated[0] ?? row, "existing");
  }
  return toLocked(row, created ? "created" : "existing");
}

export type StoredOutcome = "replayed" | "hash_divergence" | "write";

/** `stored` com o mesmo SHA → replay; SHA diferente (em `stored` ou no hash já reservado) → divergência; senão escreve. */
export function decideStoredOutcome(
  row: { readonly status: string; readonly checksumSha256: string | null },
  computedSha256: string,
): StoredOutcome {
  if (row.status === "stored") return row.checksumSha256 === computedSha256 ? "replayed" : "hash_divergence";
  if (row.checksumSha256 !== null && row.checksumSha256 !== computedSha256) return "hash_divergence";
  return "write";
}

export type HistoricalAttachmentStoredProof = {
  readonly kind: string;
  readonly storageProvider: "local" | "s3";
  readonly storageKey: string;
  readonly checksumSha256: string;
  readonly sizeBytes: bigint;
  readonly contentType: string | null;
  readonly integrityVerifiedAt: Date;
  readonly contentCheckApprovedAt: Date;
  readonly manifestRef: string | null;
  readonly importBatchId: string | null;
  readonly actorUserId: string | null;
};

/**
 * Marca a linha como `stored` (kind final, armazenamento, hash, tamanho, tipo, provas). Nunca rebaixa nem reescreve
 * `stored`: o `updateMany` é condicional (`status` diferente de `stored`). Devolve 0 se a linha já estava `stored`.
 */
export async function markHistoricalAttachmentStored(
  tx: Prisma.TransactionClient,
  tenantId: string,
  rowId: string,
  proof: HistoricalAttachmentStoredProof,
): Promise<number> {
  const current = await tx.historicalAttachment.findFirst({ where: { tenant_id: tenantId, id: rowId }, select: { manifest_ref: true } });
  const result = await tx.historicalAttachment.updateMany({
    where: { tenant_id: tenantId, id: rowId, status: { not: "stored" } },
    data: {
      status: "stored",
      kind: proof.kind,
      storage_provider: proof.storageProvider,
      storage_key: proof.storageKey,
      checksum_sha256: proof.checksumSha256,
      size_bytes: proof.sizeBytes,
      content_type: proof.contentType ?? undefined,
      integrity_verified_at: proof.integrityVerifiedAt,
      content_check_approved_at: proof.contentCheckApprovedAt,
      manifest_ref: current?.manifest_ref ?? proof.manifestRef,
      import_batch_id: proof.importBatchId ?? undefined,
      updated_by: proof.actorUserId ?? undefined,
    },
  });
  return result.count;
}

export type HistoricalAttachmentNonStoredState = {
  readonly status: string;
  readonly checksumSha256: string | null;
  readonly sizeBytes: bigint | null;
  readonly manifestRef: string | null;
  readonly actorUserId: string | null;
};

/** Grava o estado não armazenado. Condicional: linha `stored` nunca é rebaixada (0 linha = `stored_preserved`). */
export async function recordHistoricalAttachmentNonStored(
  tx: Prisma.TransactionClient,
  tenantId: string,
  rowId: string,
  state: HistoricalAttachmentNonStoredState,
): Promise<"written" | "stored_preserved"> {
  const nonStoredData = {
    status: state.status,
    storage_provider: null,
    storage_key: null,
    checksum_sha256: state.checksumSha256,
    size_bytes: state.sizeBytes,
    integrity_verified_at: null,
    content_check_approved_at: null,
    manifest_ref: state.manifestRef,
    updated_by: state.actorUserId,
  };
  const result = await tx.historicalAttachment.updateMany({ where: { tenant_id: tenantId, id: rowId, status: { not: "stored" } }, data: nonStoredData });
  return result.count === 0 ? "stored_preserved" : "written";
}

// ───────────────────── R6/E7: reserva confirmada ANTES do armazenamento e marcação depois ─────────────────────

export type ReservePendingPieceInput = {
  readonly tenantId: string;
  readonly origin: HistoricalAttachmentOrigin;
  readonly objectKey: string;
  readonly checksumSha256: string;
  readonly sizeBytes: number;
  readonly contentType: string;
  readonly placement: HistoricalAttachmentPlacementSeed;
  readonly importBatchId: string | null;
  readonly kind?: string;
  readonly manifestRef?: string | null;
  readonly actorUserId?: string | null;
};

export type ReservedPiece = {
  readonly id: string;
  readonly status: string;
  readonly storageKey: string | null;
  readonly checksumSha256: string | null;
  readonly kind: string;
  readonly outcome: "reserved" | "replayed" | "hash_divergence" | "key_divergence" | "placement_divergence";
};

/**
 * Confirma (na transação do chamador, que COMMITA antes de qualquer E/S externa) a linha da origem com a chave do
 * objeto, o hash esperado, o tamanho e o tipo. Uma linha por origem; hash diferente do já reservado ou chave diferente
 * da já reservada não são sobrescritos (devolve a divergência). `stored` com o mesmo hash = `replayed`.
 */
export async function reservePendingPieceOnTx(tx: Prisma.TransactionClient, input: ReservePendingPieceInput): Promise<ReservedPiece> {
  const locked = await lockHistoricalAttachmentByOrigin(tx, input.origin, {
    ...input.placement,
    status: "pending_ingestion",
    kind: input.kind ?? input.origin.pieceRole,
    manifestRef: input.manifestRef ?? null,
    importBatchId: input.importBatchId,
    actorUserId: input.actorUserId ?? null,
    contentType: input.contentType,
  });
  const base = { id: locked.id, status: locked.status, storageKey: locked.storageKey, checksumSha256: locked.checksumSha256, kind: locked.kind };
  if (locked.outcome === "placement_divergence") return { ...base, outcome: "placement_divergence" };
  const decision = decideStoredOutcome(locked, input.checksumSha256);
  if (decision === "replayed") return { ...base, outcome: "replayed" };
  if (decision === "hash_divergence") return { ...base, outcome: "hash_divergence" };
  if (locked.storageKey !== null && locked.storageKey !== input.objectKey) return { ...base, outcome: "key_divergence" };
  if (locked.storageKey === null || locked.checksumSha256 === null || locked.sizeBytes === null) {
    const updated = await tx.historicalAttachment.updateMany({
      where: { tenant_id: input.tenantId, id: locked.id, status: { not: "stored" } },
      data: {
        storage_key: input.objectKey,
        checksum_sha256: input.checksumSha256,
        size_bytes: BigInt(input.sizeBytes),
        content_type: locked.contentType ?? input.contentType,
        updated_by: input.actorUserId ?? null,
      },
    });
    if (updated.count === 0) return { ...base, outcome: "replayed" };
  }
  return { ...base, storageKey: input.objectKey, checksumSha256: input.checksumSha256, outcome: "reserved" };
}

export type MarkPieceStoredInput = {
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
};

export class HistoricalAttachmentStoredConflictError extends Error {
  constructor(readonly reason: "key_or_hash_diverges" | "row_not_found") {
    super(`historical_attachment_stored_conflict:${reason}`);
    this.name = "HistoricalAttachmentStoredConflictError";
  }
}

/** Reabre transação curta, trava a MESMA linha por origem, confere chave e hash e marca `stored` (ou devolve `replayed`). */
export async function markPieceStoredOnTx(tx: Prisma.TransactionClient, input: MarkPieceStoredInput): Promise<"stored" | "replayed"> {
  const o = input.origin;
  const rows = await tx.$queryRaw<RawLockedRow[]>(Prisma.sql`
    SELECT "id", "status", "kind", "checksum_sha256", "storage_key", "size_bytes", "content_type", "manifest_ref",
           "process_id", "stage", "position", "historical_record_id"
      FROM "historical_attachments"
     WHERE "tenant_id" = ${o.tenantId}::uuid AND "source_system" = ${o.sourceSystem} AND "source_table" = ${o.sourceTable}
       AND "source_key" = ${o.sourceKey} AND "source_column" = ${o.sourceColumn} AND "piece_role" = ${o.pieceRole}
       AND "variant" IS NOT DISTINCT FROM ${o.variant}
       FOR UPDATE
  `);
  const row = rows[0];
  if (row === undefined) throw new HistoricalAttachmentStoredConflictError("row_not_found");
  if (row.status === "stored") {
    if (row.storage_key === input.objectKey && row.checksum_sha256 === input.checksumSha256) return "replayed";
    throw new HistoricalAttachmentStoredConflictError("key_or_hash_diverges");
  }
  if ((row.storage_key !== null && row.storage_key !== input.objectKey) || (row.checksum_sha256 !== null && row.checksum_sha256 !== input.checksumSha256)) {
    throw new HistoricalAttachmentStoredConflictError("key_or_hash_diverges");
  }
  const count = await markHistoricalAttachmentStored(tx, input.tenantId, row.id, {
    kind: input.kind,
    storageProvider: input.storageProvider,
    storageKey: input.objectKey,
    checksumSha256: input.checksumSha256,
    sizeBytes: BigInt(input.sizeBytes),
    contentType: input.contentType,
    integrityVerifiedAt: input.integrityVerifiedAt,
    contentCheckApprovedAt: input.contentCheckApprovedAt,
    manifestRef: input.manifestRef ?? null,
    importBatchId: input.importBatchId ?? null,
    actorUserId: input.actorUserId ?? null,
  });
  return count === 0 ? "replayed" : "stored";
}
