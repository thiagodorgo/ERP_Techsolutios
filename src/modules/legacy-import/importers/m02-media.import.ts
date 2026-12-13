// B-LEG-M02-15b — executor do acervo de mídia M02 (fatia 15b). Aplica o planejador PURO de m02-media.ts
// contra o banco: verifica hash e conteúdo antes de gravar; custódia aberta vira `Attachment` com
// metadata (etapa/posição/origem), custódia encerrada vira `HistoricalAttachment` + manifesto privado.
// Repetir a mesma origem+hash não duplica peça; hash diferente para a mesma origem falha fechado e abre
// pendência explícita. A seleção de mídia a servir exige `stored` + integridade + conteúdo (M05).
// Escritas em fatias de no máximo LEGACY_M02_MEDIA_SLICE_SIZE peças, cada fatia numa transação
// `withTenantRls`; dentro da fatia, primeiro se lê o manifesto existente e só depois se escreve.
// A assinatura pendente da 15a é atualizada no lugar (plug do ingestor), sem segunda linha da coluna.
// Emenda 5 (VOLTA do #826): linha `stored` só muda por prova de bytes (R1). A gravação de estado não-`stored`
// em linha existente é condicional no próprio `updateMany` (R2); zero linha afetada = mídia preservada, que
// conta como retida e abre pendência `stored_preserved` (R3). Pendências da mesma origem se fundem (R4).

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { persistPendingSignatureOnTx } from "../legacy-import-prisma.repository.js";
import type { LegacyMediaObjectStore } from "../media/ingest.js";
import { verifyLegacyMediaBuffer } from "../media/verify.js";
import { assertM02SliceReconciled, reconcileM02MediaSlice, type M02ReconciliationRow } from "./m02.reconciliation.js";
import {
  planLegacyM02Media,
  type LegacyM02MediaCounterInput,
  type LegacyM02MediaCounterObservation,
  type LegacyM02MediaCounters,
  type LegacyM02MediaPieceInput,
  type LegacyM02MediaPrivateCopy,
  type PlannedLegacyM02MediaPiece,
} from "./m02-media.js";

/** Máximo de peças por transação; os testes leem esta constante (espelha a 15a). */
export const LEGACY_M02_MEDIA_SLICE_SIZE = 50;

/**
 * Comparação SHA-256 inteira do manifesto (M06): o hash declarado pela cópia privada e o hash já
 * gravado para a mesma origem têm de bater com o hash calculado dos bytes. Divergência falha fechado.
 */
export function verifyLegacyM02MediaPieceHash(input: {
  readonly declaredSha256: string | null;
  readonly savedSha256: string | null;
  readonly computedSha256: string;
}): { readonly ok: boolean; readonly conflict: boolean } {
  const { declaredSha256, savedSha256, computedSha256 } = input;
  const hashDiverges = (savedSha256 !== null && savedSha256 !== computedSha256) || (declaredSha256 !== null && declaredSha256 !== computedSha256);
  return { ok: !hashDiverges, conflict: hashDiverges };
}

/** Seleção de mídia a servir (M05): só `stored` com integridade E conteúdo conferidos. */
export function isServableLegacyM02Media(input: {
  readonly status: string;
  readonly integrityVerifiedAt: Date | null;
  readonly contentCheckApprovedAt: Date | null;
}): boolean {
  const { status, integrityVerifiedAt, contentCheckApprovedAt } = input;
  return Boolean(status === "stored" && integrityVerifiedAt && contentCheckApprovedAt);
}

export type LegacyM02MediaPlacement = {
  readonly process_id: string | null;
  readonly stage: string;
  readonly position: string;
};

/** Etapa/posição da peça e o dono (processo só na custódia aberta). Pura. */
export function legacyM02MediaPlacement(piece: PlannedLegacyM02MediaPiece, processId: string | null): LegacyM02MediaPlacement {
  return { process_id: processId, stage: piece.stage, position: piece.position };
}

/** Diverge se a linha já tem colocação e etapa/posição mudam, ou se o dono gravado difere. Pura. */
export function legacyM02PlacementDiverges(
  row: { readonly process_id: string | null; readonly stage: string | null; readonly position: string | null } | null,
  placement: LegacyM02MediaPlacement,
): boolean {
  if (row === null) return false;
  const placementDiverges = row.stage !== null && (row.stage !== placement.stage || row.position !== placement.position);
  const ownerDiverges = row.process_id !== null && row.process_id !== placement.process_id;
  return placementDiverges || ownerDiverges;
}

/** Completa colocação nula, sem tocar campos de prova (status/storage/hash/tamanho). */
async function fillLegacyM02MediaPlacement(
  tx: Prisma.TransactionClient,
  tenantId: string,
  rowId: string,
  placement: LegacyM02MediaPlacement,
  actorUserId: string | null,
): Promise<void> {
  await tx.historicalAttachment.updateMany({
    where: { tenant_id: tenantId, id: rowId, stage: null },
    data: {
      process_id: placement.process_id,
      stage: placement.stage,
      position: placement.position,
      updated_by: actorUserId,
    },
  });
}

function placementDivergenceIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason: `${piece.sourceColumn}:placement_divergence`,
  };
}

export type ApplyLegacyM02MediaInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly pieces: readonly LegacyM02MediaPieceInput[];
  readonly counters?: readonly LegacyM02MediaCounterInput[];
  readonly copy: LegacyM02MediaPrivateCopy;
  readonly objects: LegacyMediaObjectStore;
};

async function upsertLegacyM02MediaCounters(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  observations: readonly LegacyM02MediaCounterObservation[],
): Promise<void> {
  for (const observation of observations) {
    const owner = await resolveCounterOwner(tx, tenantId, observation);
    if (owner === null) {
      await tx.legacyImportIssue.upsert({
        where: {
          tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
            tenant_id: tenantId,
            import_batch_id: input.importBatchId,
            source_table: observation.sourceTable,
            source_key_ref: legacyIssueKeyRef(input.sourceSystem, observation.sourceTable, observation.sourceKey),
            issue_code: "ORPHAN_PARENT",
          },
        },
        create: {
          tenant_id: tenantId,
          import_batch_id: input.importBatchId,
          source_table: observation.sourceTable,
          source_key_ref: legacyIssueKeyRef(input.sourceSystem, observation.sourceTable, observation.sourceKey),
          issue_code: "ORPHAN_PARENT",
          severity: "review",
          reason: `${observation.column}:no_unique_destination`,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      });
      continue;
    }

    const existing = await tx.legacyM02MediaCounter.findFirst({
      where: {
        tenant_id: tenantId,
        source_system: input.sourceSystem,
        source_table: observation.sourceTable,
        source_key: observation.sourceKey,
        counter_column: observation.column,
      },
    });
    if (existing !== null && (existing.process_id !== owner.process_id || existing.historical_record_id !== owner.historical_record_id)) {
      await tx.legacyImportIssue.upsert({
        where: {
          tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
            tenant_id: tenantId,
            import_batch_id: input.importBatchId,
            source_table: observation.sourceTable,
            source_key_ref: legacyIssueKeyRef(input.sourceSystem, observation.sourceTable, observation.sourceKey),
            issue_code: "MISSING_MEDIA",
          },
        },
        create: {
          tenant_id: tenantId,
          import_batch_id: input.importBatchId,
          source_table: observation.sourceTable,
          source_key_ref: legacyIssueKeyRef(input.sourceSystem, observation.sourceTable, observation.sourceKey),
          issue_code: "MISSING_MEDIA",
          severity: "review",
          reason: `${observation.column}:placement_divergence`,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      });
      continue;
    }

    if (existing !== null) {
      await tx.legacyM02MediaCounter.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: existing.id } },
        data: {
          declared_count: observation.declared,
          found_count: observation.found,
          import_batch_id: input.importBatchId,
          updated_by: input.actorUserId ?? null,
        },
      });
      continue;
    }

    await tx.legacyM02MediaCounter.create({
      data: {
        tenant_id: tenantId,
        source_system: input.sourceSystem,
        source_table: observation.sourceTable,
        source_key: observation.sourceKey,
        counter_column: observation.column,
        declared_count: observation.declared,
        found_count: observation.found,
        process_id: owner.process_id,
        historical_record_id: owner.historical_record_id,
        import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      },
    });
  }
}

async function resolveCounterOwner(
  tx: Prisma.TransactionClient,
  tenantId: string,
  observation: LegacyM02MediaCounterObservation,
): Promise<{ readonly process_id: string | null; readonly historical_record_id: string | null } | null> {
  if (observation.custody === null) {
    return { process_id: null, historical_record_id: null };
  }
  if (observation.custody.kind === "open") {
    const process = await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: observation.custody.processId }, select: { id: true } });
    return process === null ? null : { process_id: process.id, historical_record_id: null };
  }
  const record = await tx.historicalRecord.findFirst({ where: { tenant_id: tenantId, id: observation.custody.historicalRecordId }, select: { id: true } });
  return record === null ? null : { process_id: null, historical_record_id: record.id };
}

export async function applyLegacyM02Media(
  client: PrismaClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
): Promise<LegacyM02MediaCounters> {
  const plan = await planLegacyM02Media({
    sourceSystem: input.sourceSystem,
    pieces: input.pieces,
    counters: input.counters,
    copy: input.copy,
  });
  const declaredByRef = new Map(input.pieces.map((piece) => [piece.sourceRef, piece.declaredSha256 ?? null]));

  let total = 0;
  let stored = 0;
  let absent = 0;
  let held = 0;
  for (let start = 0; start < plan.pieces.length; start += LEGACY_M02_MEDIA_SLICE_SIZE) {
    const slice = plan.pieces.slice(start, start + LEGACY_M02_MEDIA_SLICE_SIZE);
    const counters = await withTenantRls(client, tenantId, (tx) =>
      applySlice(tx, tenantId, input, plan.issues, declaredByRef, slice),
    );
    total += counters.total;
    stored += counters.stored;
    absent += counters.absent;
    held += counters.held;
  }
  await withTenantRls(client, tenantId, (tx) => upsertLegacyM02MediaCounters(tx, tenantId, input, plan.counterObservations));
  return { total, stored, absent, held };
}

async function applySlice(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  planIssues: readonly LegacyImportIssueDraft[],
  declaredByRef: ReadonlyMap<string, string | null>,
  slice: readonly PlannedLegacyM02MediaPiece[],
): Promise<LegacyM02MediaCounters> {
  // Lê o manifesto existente das origens da fatia ANTES de escrever (repetição converge).
  const existingByRef = new Map<string, { readonly id: string; readonly checksumSha256: string | null; readonly status: string; readonly kind: string }>();
  const existingKindByHistoricalOrigin = await readInitialHistoricalKinds(tx, tenantId, slice);
  if (slice.length > 0) {
    const found = await tx.historicalAttachment.findMany({
      where: { tenant_id: tenantId, manifest_ref: { in: slice.map((piece) => piece.sourceRef) } },
    });
    for (const row of found) {
      if (row.manifest_ref !== null) {
        existingByRef.set(row.manifest_ref, { id: row.id, checksumSha256: row.checksum_sha256, status: row.status, kind: row.kind });
      }
    }
  }

  let stored = 0;
  let absent = 0;
  let held = 0;
  const issues: LegacyImportIssueDraft[] = [...planIssues];

  for (const piece of slice) {
    // Custódia resolvida tenant-first: alvo de outra organização (ou inexistente) → pendência, sem escrita.
    const target = await resolveCustody(tx, tenantId, piece);
    if (target === null) {
      issues.push(orphanIssue(input.sourceSystem, piece));
      held += 1;
      continue;
    }

    const placement = legacyM02MediaPlacement(piece, target.processId);
    const placementRow = await findLegacyM02MediaManifestRow(tx, tenantId, piece, target.historicalRecordId);
    if (legacyM02PlacementDiverges(placementRow, placement)) {
      issues.push(placementDivergenceIssue(input.sourceSystem, piece));
      held += 1;
      continue;
    }
    if (placementRow !== null) {
      await fillLegacyM02MediaPlacement(tx, tenantId, placementRow.id, placement, input.actorUserId ?? null);
    }

    const existing = existingByRef.get(piece.sourceRef) ?? null;
    if (piece.status === "stored" && piece.bytes !== null && piece.checksumSha256 !== null) {
      const hashCheck = verifyLegacyM02MediaPieceHash({
        declaredSha256: declaredByRef.get(piece.sourceRef) ?? null,
        savedSha256: existing?.checksumSha256 ?? null,
        computedSha256: piece.checksumSha256,
      });
      if (hashCheck.conflict) {
        // Falha fechado: a origem gravada fica intacta e a divergência vira pendência explícita.
        issues.push(hashConflictIssue(input.sourceSystem, piece));
        held += 1;
        continue;
      }
      if (existing !== null && existing.status === "stored") {
        stored += 1; // replay: mesma origem+hash, nada novo.
        continue;
      }
      const verified = await verifyLegacyMediaBuffer({ tenantId, evidenceId: piece.sourceRef, buffer: piece.bytes });
      const storedObject = await input.objects.storeVerified({
        tenantId,
        importBatchId: input.importBatchId,
        buffer: piece.bytes,
        checksumSha256: verified.checksumSha256,
        sizeBytes: verified.sizeBytes,
        mimeType: verified.mimeType,
        verification: verified.storageVerification,
      });
      if (piece.kind === "signature" && target.historicalRecordId !== null) {
        // Plug do ingestor: atualiza a linha pendente da 15a no lugar (1 linha por coluna).
        const persistedSignature = await persistPendingSignatureOnTx(tx, {
          tenantId,
          historicalRecordId: target.historicalRecordId,
          sourceTable: piece.sourceTable,
          sourceColumn: piece.sourceColumn,
          kind: "signature",
          storageProvider: storedObject.storageProvider,
          storageKey: storedObject.storageKey,
          checksumSha256: verified.checksumSha256,
          sizeBytes: BigInt(verified.sizeBytes),
          manifestRef: piece.sourceRef,
          importBatchId: input.importBatchId,
          integrityVerifiedAt: verified.integrityVerifiedAt,
          contentCheckApprovedAt: verified.contentCheckApprovedAt,
          actorUserId: input.actorUserId ?? null,
        });
        await fillLegacyM02MediaPlacement(tx, tenantId, persistedSignature.id, placement, input.actorUserId ?? null);
      } else {
        await upsertManifestRow(tx, tenantId, piece, placement, {
          historicalRecordId: target.historicalRecordId,
          status: "stored",
          storageProvider: storedObject.storageProvider,
          storageKey: storedObject.storageKey,
          checksumSha256: verified.checksumSha256,
          sizeBytes: BigInt(verified.sizeBytes),
          integrityVerifiedAt: verified.integrityVerifiedAt,
          contentCheckApprovedAt: verified.contentCheckApprovedAt,
          importBatchId: input.importBatchId,
          actorUserId: input.actorUserId ?? null,
        });
      }
      if (target.processId !== null) {
        await storeOpenAttachment(tx, tenantId, piece, target.processId, {
          storageProvider: storedObject.storageProvider,
          storageKey: storedObject.storageKey,
          checksumSha256: verified.checksumSha256,
          sizeBytes: verified.sizeBytes,
          mimeType: verified.mimeType,
          importBatchId: input.importBatchId,
          actorUserId: input.actorUserId ?? null,
        });
      }
      stored += 1;
      continue;
    }

    // Ausente / scan_failed / quarantine: registra o estado no manifesto, sem storage e sem bytes — mas
    // nunca sobre linha `stored` (R1/R2): a decisão é do `updateMany` condicional, não de uma leitura prévia.
    const outcome = await recordLegacyM02MediaNonStoredState(tx, tenantId, piece, placement, {
      historicalRecordId: target.historicalRecordId,
      status: piece.status,
      checksumSha256: piece.checksumSha256,
      sizeBytes: piece.sizeBytes === null ? null : BigInt(piece.sizeBytes),
      importBatchId: input.importBatchId,
      actorUserId: input.actorUserId ?? null,
    });
    if (outcome === "stored_preserved") {
      // R3: a mídia gravada fica intacta; a peça conta como retida (não como ausente) e vira pendência.
      issues.push(storedPreservedIssue(input.sourceSystem, piece, piece.status === "missing" ? "origin_absent" : piece.status));
      held += 1;
      continue;
    }
    if (piece.status === "missing") absent += 1;
    else held += 1;
  }

  for (const issue of mergeLegacyM02MediaIssueDrafts(issues)) {
    await tx.legacyImportIssue.upsert({
      where: {
        tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
          tenant_id: tenantId,
          import_batch_id: input.importBatchId,
          source_table: issue.sourceTable,
          source_key_ref: issue.sourceKeyRef,
          issue_code: issue.issueCode,
        },
      },
      create: {
        tenant_id: tenantId,
        import_batch_id: input.importBatchId,
        source_table: issue.sourceTable,
        source_key_ref: issue.sourceKeyRef,
        issue_code: issue.issueCode,
        severity: issue.severity,
        reason: issue.reason,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      },
      update: {},
    });
  }

  const mediaReport = await readMediaParity(tx, tenantId, input.sourceSystem, slice, existingByRef, existingKindByHistoricalOrigin, declaredByRef);
  assertM02SliceReconciled(mediaReport);
  return { total: slice.length, stored, absent, held };
}

async function readInitialHistoricalKinds(
  tx: Prisma.TransactionClient,
  tenantId: string,
  slice: readonly PlannedLegacyM02MediaPiece[],
): Promise<ReadonlyMap<string, string>> {
  const origins = slice.flatMap((piece) => piece.kind === "signature" && piece.custody.kind === "closed"
    ? [{ historical_record_id: piece.custody.historicalRecordId, source_table: piece.sourceTable, source_column: piece.sourceColumn }]
    : []);
  const kinds = new Map<string, string>();
  if (origins.length === 0) return kinds;
  const rows = await tx.historicalAttachment.findMany({ where: { tenant_id: tenantId, OR: origins } });
  for (const row of rows) {
    kinds.set(JSON.stringify([row.historical_record_id, row.source_table, row.source_column]), row.kind);
  }
  return kinds;
}

async function readMediaParity(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceSystem: string,
  slice: readonly PlannedLegacyM02MediaPiece[],
  existingByRef: ReadonlyMap<string, { readonly status: string; readonly checksumSha256: string | null; readonly kind: string }>,
  existingKindByHistoricalOrigin: ReadonlyMap<string, string>,
  declaredByRef: ReadonlyMap<string, string | null>,
) {
  const expected: M02ReconciliationRow[] = [];
  const observed: M02ReconciliationRow[] = [];
  for (const piece of slice) {
    const sourceKeyRef = legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey);
    const target = await resolveCustody(tx, tenantId, piece);
    const manifest = await tx.historicalAttachment.findFirst({ where: {
      tenant_id: tenantId, manifest_ref: piece.sourceRef, source_column: piece.sourceColumn,
    } });
    const incomingPlacement = legacyM02MediaPlacement(piece, target?.processId ?? null);
    const placementDiverges = manifest !== null && legacyM02PlacementDiverges(manifest, incomingPlacement);
    const attachmentProcessId = placementDiverges ? manifest.process_id : target?.processId;
    const attachment = attachmentProcessId ? await tx.attachment.findFirst({ where: {
      tenant_id: tenantId, entity_type: "impound_process", entity_id: attachmentProcessId, deleted_at: null,
      metadata: { path: ["sourceRef"], equals: piece.sourceRef },
    } }) : null;
    const prior = existingByRef.get(piece.sourceRef);
    const conflict = piece.status === "stored" && piece.checksumSha256 !== null && verifyLegacyM02MediaPieceHash({
      declaredSha256: declaredByRef.get(piece.sourceRef) ?? null,
      savedSha256: prior?.checksumSha256 ?? null,
      computedSha256: piece.checksumSha256,
    }).conflict;
    const expectedStatus = target === null ? prior?.status ?? null : conflict ? prior?.status ?? null :
      piece.status !== "stored" && prior?.status === "stored" ? "stored" : piece.status;
    const expectedChecksum = target === null ? prior?.checksumSha256 ?? null : conflict || (piece.status !== "stored" && prior?.status === "stored")
      ? prior?.checksumSha256 ?? null : piece.checksumSha256;
    const initialHistoricalKind = piece.custody.kind === "closed"
      ? existingKindByHistoricalOrigin.get(JSON.stringify([piece.custody.historicalRecordId, piece.sourceTable, piece.sourceColumn]))
      : undefined;
    const keepsPriorKind = target === null || conflict || (prior?.status === "stored") || piece.status !== "stored";
    const expectedKind = expectedStatus === null ? null : keepsPriorKind ? prior?.kind ?? initialHistoricalKind ?? piece.kind : piece.kind;
    const shouldHaveOpenAttachment = attachmentProcessId !== null && attachmentProcessId !== undefined && expectedStatus === "stored";
    const expectedFields: Record<string, unknown> = {
      "manifest.status": expectedStatus,
      "manifest.checksum_sha256": expectedChecksum,
      "manifest.source_table": expectedStatus === null ? null : piece.sourceTable,
      "manifest.source_column": expectedStatus === null ? null : piece.sourceColumn,
      "manifest.kind": expectedKind,
      "manifest.has_storage": expectedStatus === "stored",
      "manifest.integrity_verified": expectedStatus === "stored",
      "manifest.content_approved": expectedStatus === "stored",
      "attachment.present": shouldHaveOpenAttachment,
    };
    const actualFields: Record<string, unknown> = {
      "manifest.status": manifest?.status ?? null,
      "manifest.checksum_sha256": manifest?.checksum_sha256 ?? null,
      "manifest.source_table": manifest?.source_table ?? null,
      "manifest.source_column": manifest?.source_column ?? null,
      "manifest.kind": manifest?.kind ?? null,
      "manifest.has_storage": manifest?.storage_key !== null && manifest?.storage_key !== undefined,
      "manifest.integrity_verified": manifest?.integrity_verified_at !== null && manifest?.integrity_verified_at !== undefined,
      "manifest.content_approved": manifest?.content_check_approved_at !== null && manifest?.content_check_approved_at !== undefined,
      "attachment.present": attachment !== null,
    };
    if (shouldHaveOpenAttachment) {
      expectedFields["attachment.checksum_sha256"] = expectedChecksum;
      expectedFields["attachment.stage"] = placementDiverges ? manifest?.stage ?? null : piece.stage;
      expectedFields["attachment.position"] = placementDiverges ? manifest?.position ?? null : piece.position;
      actualFields["attachment.checksum_sha256"] = attachment?.checksum_sha256 ?? null;
      actualFields["attachment.stage"] = (attachment?.metadata as Record<string, unknown> | null)?.stage ?? null;
      actualFields["attachment.position"] = (attachment?.metadata as Record<string, unknown> | null)?.position ?? null;
    }
    expected.push({ sourceTable: piece.sourceTable, sourceKeyRef, originRef: piece.sourceRef, fields: expectedFields });
    observed.push({ sourceTable: piece.sourceTable, sourceKeyRef, originRef: piece.sourceRef, fields: actualFields });
  }
  return reconcileM02MediaSlice(expected, observed);
}

async function resolveCustody(
  tx: Prisma.TransactionClient,
  tenantId: string,
  piece: PlannedLegacyM02MediaPiece,
): Promise<{ readonly processId: string | null; readonly historicalRecordId: string | null } | null> {
  if (piece.custody.kind === "open") {
    const process = await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: piece.custody.processId }, select: { id: true } });
    return process === null ? null : { processId: process.id, historicalRecordId: null };
  }
  const record = await tx.historicalRecord.findFirst({ where: { tenant_id: tenantId, id: piece.custody.historicalRecordId }, select: { id: true } });
  return record === null ? null : { processId: null, historicalRecordId: record.id };
}

async function upsertManifestRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  piece: PlannedLegacyM02MediaPiece,
  placement: LegacyM02MediaPlacement,
  data: {
    readonly historicalRecordId: string | null;
    readonly status: string;
    readonly storageProvider: "local" | "s3" | null;
    readonly storageKey: string | null;
    readonly checksumSha256: string | null;
    readonly sizeBytes: bigint | null;
    readonly integrityVerifiedAt: Date | null;
    readonly contentCheckApprovedAt: Date | null;
    readonly importBatchId: string;
    readonly actorUserId: string | null;
  },
): Promise<void> {
  const existing = await tx.historicalAttachment.findFirst({
    where: { tenant_id: tenantId, manifest_ref: piece.sourceRef, source_column: piece.sourceColumn },
  });
  if (existing !== null) {
    await tx.historicalAttachment.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: existing.id } },
      data: {
        status: data.status,
        storage_provider: data.storageProvider,
        storage_key: data.storageKey,
        checksum_sha256: data.checksumSha256,
        size_bytes: data.sizeBytes,
        integrity_verified_at: data.integrityVerifiedAt,
        content_check_approved_at: data.contentCheckApprovedAt,
        updated_by: data.actorUserId,
      },
    });
    return;
  }
  await tx.historicalAttachment.create({
    data: {
      ...placement,
      tenant_id: tenantId,
      historical_record_id: data.historicalRecordId,
      source_table: piece.sourceTable,
      source_column: piece.sourceColumn,
      kind: piece.kind,
      status: data.status,
      storage_provider: data.storageProvider,
      storage_key: data.storageKey,
      checksum_sha256: data.checksumSha256,
      size_bytes: data.sizeBytes,
      manifest_ref: piece.sourceRef,
      import_batch_id: data.importBatchId,
      integrity_verified_at: data.integrityVerifiedAt,
      content_check_approved_at: data.contentCheckApprovedAt,
      created_by: data.actorUserId,
      updated_by: data.actorUserId,
    },
  });
}

/**
 * R5: localiza a linha do manifesto de UMA peça por uma busca só. Assinatura em custódia encerrada: pela
 * mesma chave do `persistPendingSignatureOnTx` (registro histórico + tabela + coluna), que enxerga a linha
 * `pending_ingestion` da 15a; demais peças: por `manifest_ref` + coluna. `tenant_id` sempre no `where`.
 */
async function findLegacyM02MediaManifestRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  piece: PlannedLegacyM02MediaPiece,
  historicalRecordId: string | null,
): Promise<{ readonly id: string; readonly process_id: string | null; readonly stage: string | null; readonly position: string | null } | null> {
  if (piece.kind === "signature" && historicalRecordId !== null) {
    return tx.historicalAttachment.findFirst({
      where: { tenant_id: tenantId, historical_record_id: historicalRecordId, source_table: piece.sourceTable, source_column: piece.sourceColumn },
      select: { id: true, process_id: true, stage: true, position: true },
    });
  }
  return tx.historicalAttachment.findFirst({
    where: { tenant_id: tenantId, manifest_ref: piece.sourceRef, source_column: piece.sourceColumn },
    select: { id: true, process_id: true, stage: true, position: true },
  });
}

/**
 * R1/R2: grava o estado não-`stored` (ausente, scan_failed, quarantine) de uma peça. Sem linha → cria. Com
 * linha → `updateMany` condicional (`status` diferente de `stored`); zero linha afetada = a mídia `stored`
 * foi preservada. Não toca `kind`. Sem leitura de status antes do `updateMany`: outra passada pode gravar
 * `stored` no intervalo.
 */
async function recordLegacyM02MediaNonStoredState(
  tx: Prisma.TransactionClient,
  tenantId: string,
  piece: PlannedLegacyM02MediaPiece,
  placement: LegacyM02MediaPlacement,
  data: {
    readonly historicalRecordId: string | null;
    readonly status: string;
    readonly checksumSha256: string | null;
    readonly sizeBytes: bigint | null;
    readonly importBatchId: string;
    readonly actorUserId: string | null;
  },
): Promise<"written" | "stored_preserved"> {
  const existing = await findLegacyM02MediaManifestRow(tx, tenantId, piece, data.historicalRecordId);
  if (existing === null) {
    await tx.historicalAttachment.create({
      data: {
        ...placement,
        tenant_id: tenantId,
        historical_record_id: data.historicalRecordId,
        source_table: piece.sourceTable,
        source_column: piece.sourceColumn,
        kind: piece.kind,
        status: data.status,
        storage_provider: null,
        storage_key: null,
        checksum_sha256: data.checksumSha256,
        size_bytes: data.sizeBytes,
        manifest_ref: piece.sourceRef,
        import_batch_id: data.importBatchId,
        integrity_verified_at: null,
        content_check_approved_at: null,
        created_by: data.actorUserId,
        updated_by: data.actorUserId,
      },
    });
    return "written";
  }
  const updated = await tx.historicalAttachment.updateMany({
    where: { tenant_id: tenantId, id: existing.id, status: { not: "stored" } },
    data: {
      status: data.status,
      storage_provider: null,
      storage_key: null,
      checksum_sha256: data.checksumSha256,
      size_bytes: data.sizeBytes,
      integrity_verified_at: null,
      content_check_approved_at: null,
      manifest_ref: piece.sourceRef,
      updated_by: data.actorUserId,
    },
  });
  return updated.count === 0 ? "stored_preserved" : "written";
}

/**
 * R4: funde, na passada, as pendências com a mesma chave (tabela + origem + código) num rascunho só; os
 * motivos se unem por `;`, sem repetição, na ordem de chegada. Pura.
 */
export function mergeLegacyM02MediaIssueDrafts(drafts: readonly LegacyImportIssueDraft[]): LegacyImportIssueDraft[] {
  const merged = new Map<string, { readonly draft: LegacyImportIssueDraft; readonly reasons: string[] }>();
  for (const draft of drafts) {
    const key = JSON.stringify([draft.sourceTable, draft.sourceKeyRef, draft.issueCode]);
    const entry = merged.get(key) ?? { draft, reasons: [] };
    for (const reason of draft.reason.split(";")) {
      if (reason !== "" && !entry.reasons.includes(reason)) entry.reasons.push(reason);
    }
    merged.set(key, entry);
  }
  return [...merged.values()].map(({ draft, reasons }) => ({ ...draft, reason: reasons.join(";") }));
}

async function storeOpenAttachment(
  tx: Prisma.TransactionClient,
  tenantId: string,
  piece: PlannedLegacyM02MediaPiece,
  processId: string,
  data: {
    readonly storageProvider: "local" | "s3";
    readonly storageKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: number;
    readonly mimeType: string;
    readonly importBatchId: string;
    readonly actorUserId: string | null;
  },
): Promise<void> {
  const existing = await tx.attachment.findFirst({
    where: { tenant_id: tenantId, entity_type: "impound_process", entity_id: processId, deleted_at: null, metadata: { path: ["sourceRef"], equals: piece.sourceRef } },
  });
  if (existing !== null) return;
  await tx.attachment.create({
    data: {
      tenant_id: tenantId,
      entity_type: "impound_process",
      entity_id: processId,
      file_name: null,
      content_type: data.mimeType,
      size_bytes: data.sizeBytes,
      checksum_sha256: data.checksumSha256,
      storage_provider: data.storageProvider,
      storage_key: data.storageKey,
      // Marcador opaco interno; nunca a URL/path/bucket/key do legado. O download usa storage_key verificado.
      file_url: `legacy-media:${piece.sourceRef}`,
      status: "stored",
      metadata: {
        stage: piece.stage,
        position: piece.position,
        sourceRef: piece.sourceRef,
        sourceTable: piece.sourceTable,
        sourceKey: piece.sourceKey,
        sourceColumn: piece.sourceColumn,
        availability: "disponivel",
      },
      uploaded_by: data.actorUserId,
      created_by: data.actorUserId,
    },
  });
}

function orphanIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "ORPHAN_PARENT",
    severity: "review",
    reason: `${piece.sourceColumn}:no_unique_destination`,
  };
}

/** R3: pendência da mídia `stored` preservada; `cause` ∈ origin_absent · scan_failed · quarantine. */
function storedPreservedIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece, cause: string): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason: `${piece.sourceColumn}:stored_preserved:${cause}`,
  };
}

function hashConflictIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason: `${piece.sourceColumn}:hash_divergence`,
  };
}
