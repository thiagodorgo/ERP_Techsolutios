// B-LEG-M02-15b — executor do acervo de mídia M02 (fatia 15b), com a identidade e a colocação da peça do
// 15b-fix (PR-1, R5/R6). Aplica o planejador PURO de m02-media.ts contra o banco: verifica hash e conteúdo
// antes de gravar. UMA peça = UMA linha em `historical_attachments` (pela origem: sistema, tabela, chave da linha
// legada, coluna e papel), ZERO `attachments` do dossiê e UM objeto físico, na chave de identidade da peça.
// Ordem durável (sem transação SQL aberta sobre E/S externa):
//   A) transação curta: resolve custódia/origem, trava a linha por origem, decide (replay · divergência · escrever),
//      CONFIRMA a linha `pending_ingestion` com chave, hash esperado, tamanho e tipo;
//   B) fora de transação: verifica os bytes e cria o objeto SÓ SE AUSENTE (mesma chave em qualquer lote);
//   C) transação curta: trava a mesma linha, confere chave/hash e marca `stored`; estados não armazenados, pendências
//      e a paridade da fatia.
// Se C recuar depois de B, a linha `pending` confirmada aponta ao objeto único: a passada seguinte (qualquer lote) ou o
// reconciliador o verifica e só marca `stored`. Hash diferente para a mesma origem falha fechado e abre pendência.
// A seleção de mídia a servir exige `stored` + integridade + conteúdo (M05). Fatias de no máximo
// LEGACY_M02_MEDIA_SLICE_SIZE peças. Emenda 5 (VOLTA do #826): linha `stored` só muda por prova de bytes (R1); a
// gravação de estado não-`stored` é condicional (R2); zero linha afetada = mídia preservada (R3); pendências da mesma
// origem se fundem (R4).

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { sniffMimeType } from "../../evidence/content-sniff.js";
import { PrismaImpoundRepository } from "../../impound/impound-prisma.repository.js";
import {
  decideStoredOutcome,
  HistoricalAttachmentOriginError,
  lockHistoricalAttachmentByOrigin,
  markPieceStoredOnTx,
  recordHistoricalAttachmentNonStored,
  reservePendingPieceOnTx,
  resolveHistoricalAttachmentOrigin,
  type HistoricalAttachmentOrigin,
} from "../../legacy-archive/historical-attachment-origin.js";
import {
  legacyIssueKeyRef,
  mergeLegacyImportIssueReasons,
  upsertLegacyImportIssuePreservingReasons,
} from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { HISTORICAL_ATTACHMENT_OBJECT_CONFLICT, LegacyMediaIngestError } from "../media/ingest-error.js";
import type { LegacyMediaObjectStore } from "../media/ingest.js";
import { legacyAttachmentObjectKey } from "../media/legacy-media-object-key.js";
import { verifyLegacyMediaBuffer, type LegacyMediaVerification } from "../media/verify.js";
import { assertM02SliceReconciled, reconcileM02MediaSlice, type M02ReconciliationRow } from "./m02.reconciliation.js";
import { episodesFromEvents, pickLegacyCustodyEpisodeAt, readLegacyCustodyEvents } from "./legacy-custody-timeline.js";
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

async function resolveCounterOwner(
  tx: Prisma.TransactionClient,
  tenantId: string,
  observation: LegacyM02MediaCounterObservation,
  requireProvenYard: boolean,
): Promise<{ readonly process_id: string | null; readonly historical_record_id: string | null } | null> {
  if (observation.custody === null) {
    return { process_id: null, historical_record_id: null };
  }
  if (observation.custody.kind === "unresolved") return null;
  if (observation.custody.kind === "open") {
    const process = await tx.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: observation.custody.processId, ...(requireProvenYard && { yard_id: { not: null } }) },
      select: { id: true },
    });
    return process === null ? null : { process_id: process.id, historical_record_id: null };
  }
  const record = await tx.historicalRecord.findFirst({ where: { tenant_id: tenantId, id: observation.custody.historicalRecordId }, select: { id: true } });
  if (!record || (requireProvenYard && !await hasExactHistoricalYard(tx, tenantId, record.id))) return null;
  return { process_id: null, historical_record_id: record.id };
}

async function upsertLegacyM02MediaCounters(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  observations: readonly LegacyM02MediaCounterObservation[],
): Promise<void> {
  for (const observation of observations) {
    const owner = await resolveCounterOwner(tx, tenantId, observation, input.requireProvenYard === true);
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

export type ApplyLegacyM02MediaInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly requireProvenYard?: true;
  readonly pieces: readonly LegacyM02MediaPieceInput[];
  readonly counters?: readonly LegacyM02MediaCounterInput[];
  readonly copy: LegacyM02MediaPrivateCopy;
  readonly objects: Pick<LegacyMediaObjectStore, "storeVerified">;
};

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
    const counters = await applySlice(client, tenantId, input, plan.issues, declaredByRef, slice);
    total += counters.total;
    stored += counters.stored;
    absent += counters.absent;
    held += counters.held;
  }
  await withTenantRls(client, tenantId, (tx) => upsertLegacyM02MediaCounters(tx, tenantId, input, plan.counterObservations));
  return { total, stored, absent, held };
}

type RowSnapshot = {
  readonly id: string;
  readonly status: string;
  readonly kind: string;
  readonly checksum_sha256: string | null;
  readonly storage_key: string | null;
  readonly integrity_verified_at: Date | null;
  readonly content_check_approved_at: Date | null;
  readonly process_id: string | null;
  readonly stage: string | null;
  readonly position: string | null;
};

const SNAPSHOT_SELECT = {
  id: true,
  status: true,
  kind: true,
  checksum_sha256: true,
  storage_key: true,
  integrity_verified_at: true,
  content_check_approved_at: true,
  process_id: true,
  stage: true,
  position: true,
} as const;

type PieceDecision =
  | { readonly kind: "orphan"; readonly piece: PlannedLegacyM02MediaPiece }
  // Nada foi escrito para a peça (divergência, conflito de sistema ou de hash): a linha, se existia, segue intacta.
  | {
      readonly kind: "blocked";
      readonly piece: PlannedLegacyM02MediaPiece;
      readonly origin: HistoricalAttachmentOrigin | null;
      readonly snapshot: RowSnapshot | null;
      readonly issue: LegacyImportIssueDraft;
    }
  | { readonly kind: "replayed"; readonly piece: PlannedLegacyM02MediaPiece; readonly origin: HistoricalAttachmentOrigin; readonly snapshot: RowSnapshot | null }
  | {
      readonly kind: "write";
      readonly piece: PlannedLegacyM02MediaPiece;
      readonly origin: HistoricalAttachmentOrigin;
      readonly snapshot: RowSnapshot | null;
      readonly objectKey: string;
    }
  | {
      readonly kind: "non_stored";
      readonly piece: PlannedLegacyM02MediaPiece;
      readonly origin: HistoricalAttachmentOrigin;
      readonly snapshot: RowSnapshot | null;
      readonly rowId: string;
    };

type WriteDecision = Extract<PieceDecision, { kind: "write" }>;
type StoredResult = { readonly decision: WriteDecision; readonly verified: LegacyMediaVerification; readonly storageProvider: "local" | "s3" };

async function applySlice(
  client: PrismaClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  planIssues: readonly LegacyImportIssueDraft[],
  declaredByRef: ReadonlyMap<string, string | null>,
  slice: readonly PlannedLegacyM02MediaPiece[],
): Promise<LegacyM02MediaCounters> {
  const issues: LegacyImportIssueDraft[] = [...planIssues];
  let stored = 0;
  let absent = 0;
  let held = 0;

  // Fase A — decisão e reserva CONFIRMADAS antes de qualquer E/S externa. B-GRV-M02-15: os eventos datados da
  // passagem entram na cadeia assinada pela porta do impound, com a MESMA transação da fase (E-CX-03): se a fase
  // recua, evento, head, cross-anchor e reserva recuam juntos.
  const owners = new Map<string, string | null>();
  const decisions = await withTenantRls(client, tenantId, async (tx) => {
    const impound = new PrismaImpoundRepository(tx);
    const made: PieceDecision[] = [];
    for (const piece of slice) {
      made.push(await commitPendingPiece(tx, tenantId, input, declaredByRef, piece, impound, owners));
    }
    return made;
  });

  // Fase B — fora de transação: verifica os bytes e cria o objeto SÓ SE AUSENTE, na chave de identidade.
  const results: StoredResult[] = [];
  const conflicted = new Set<string>();
  for (const decision of decisions) {
    if (decision.kind !== "write" || decision.piece.bytes === null) continue;
    const piece = decision.piece;
    const verified = await verifyLegacyMediaBuffer({ tenantId, evidenceId: piece.sourceRef, buffer: decision.piece.bytes });
    try {
      const storedObject = await input.objects.storeVerified({
        tenantId,
        importBatchId: input.importBatchId,
        buffer: decision.piece.bytes,
        checksumSha256: verified.checksumSha256,
        sizeBytes: verified.sizeBytes,
        mimeType: verified.mimeType,
        verification: verified.storageVerification,
        objectKey: decision.objectKey,
      });
      if (storedObject.storageKey !== decision.objectKey) throw new LegacyMediaIngestError("object_key_ignored");
      results.push({ decision, verified, storageProvider: storedObject.storageProvider });
    } catch (error) {
      if (error instanceof LegacyMediaIngestError && error.reason === HISTORICAL_ATTACHMENT_OBJECT_CONFLICT) {
        // Falha fechada: a linha segue `pending` (nunca `stored` por inferência) e vira pendência explícita.
        conflicted.add(piece.sourceRef);
        issues.push(objectConflictIssue(input.sourceSystem, piece));
        continue;
      }
      if (input.requireProvenYard) throw new LegacyMediaIngestError("private_object_store_unavailable");
      throw error;
    }
  }

  // Fase C — transação curta: marca `stored`, grava os estados não armazenados, pendências e a paridade.
  await withTenantRls(client, tenantId, async (tx) => {
    for (const result of results) {
      const { decision, verified, storageProvider } = result;
      await markPieceStoredOnTx(tx, {
        tenantId,
        origin: decision.origin,
        objectKey: decision.objectKey,
        checksumSha256: verified.checksumSha256,
        sizeBytes: verified.sizeBytes,
        contentType: verified.mimeType,
        storageProvider,
        kind: decision.piece.kind,
        integrityVerifiedAt: verified.integrityVerifiedAt,
        contentCheckApprovedAt: verified.contentCheckApprovedAt,
        manifestRef: decision.piece.sourceRef,
        importBatchId: input.importBatchId,
        actorUserId: input.actorUserId ?? null,
      });
      stored += 1;
    }

    const preserved = new Set<string>();
    for (const decision of decisions) {
      const piece = decision.piece;
      if (decision.kind === "orphan") {
        issues.push(orphanIssue(input.sourceSystem, piece));
        held += 1;
      } else if (decision.kind === "blocked") {
        issues.push(decision.issue);
        held += 1;
      } else if (decision.kind === "replayed") {
        stored += 1; // replay: mesma origem+hash, nada novo.
      } else if (decision.kind === "write") {
        if (conflicted.has(piece.sourceRef)) held += 1;
      } else {
        // Ausente / scan_failed / quarantine: registra o estado, sem storage e sem bytes — mas nunca sobre linha
        // `stored` (R1/R2): a decisão é do `updateMany` condicional, não de uma leitura prévia.
        const outcome = await recordHistoricalAttachmentNonStored(tx, tenantId, decision.rowId, {
          status: piece.status,
          checksumSha256: piece.checksumSha256,
          sizeBytes: piece.sizeBytes === null ? null : BigInt(piece.sizeBytes),
          manifestRef: piece.sourceRef,
          actorUserId: input.actorUserId ?? null,
        });
        if (outcome === "stored_preserved") {
          // R3: a mídia gravada fica intacta; a peça conta como retida (não como ausente) e vira pendência.
          preserved.add(piece.sourceRef);
          issues.push(storedPreservedIssue(input.sourceSystem, piece, piece.status === "missing" ? "origin_absent" : piece.status));
          held += 1;
        } else if (piece.status === "missing") absent += 1;
        else held += 1;
      }
    }

    for (const issue of mergeLegacyM02MediaIssueDrafts(issues)) {
      // B-GRV-LEGADO-CONTEUDO: a razão nova de uma passada seguinte entra sem apagar a primeira; pendência já
      // decidida não muda (a razão nova fica só no histórico).
      await upsertLegacyImportIssuePreservingReasons(tx, {
        tenantId,
        importBatchId: input.importBatchId,
        issue,
        actorUserId: input.actorUserId ?? null,
      });
    }

    const mediaReport = await readMediaParity(tx, input.sourceSystem, decisions, conflicted, preserved, owners);
    assertM02SliceReconciled(mediaReport);
  });
  return { total: slice.length, stored, absent, held };
}

/**
 * Fase A, por peça (na transação do chamador): custódia tenant-first → origem → trava da linha por origem → decisão
 * (`replayed` · divergência · `write`) → reserva confirmada (`pending_ingestion` com chave, hash esperado, tamanho e tipo).
 */
async function commitPendingPiece(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  declaredByRef: ReadonlyMap<string, string | null>,
  piece: PlannedLegacyM02MediaPiece,
  impound: PrismaImpoundRepository,
  owners: Map<string, string | null>,
): Promise<PieceDecision> {
  // B-GRV-M02-15 (E-CX-06; decisão do dono, item 5) — sem instante válido a peça fica retida para revisão: nenhuma
  // passagem é presumida e nada é escrito (linha, evento da cadeia, head, cross-anchor).
  if (piece.custody.kind === "unresolved") {
    return { kind: "blocked", piece, origin: null, snapshot: null, issue: custodyEpisodeIssue(input.sourceSystem, piece, "no_unique_destination") };
  }
  const eventAt = piece.eventAt;
  const undatedIssue: PieceDecision = { kind: "blocked", piece, origin: null, snapshot: null, issue: undatedCustodyIssue(input.sourceSystem, piece) };
  if (eventAt === null) return undatedIssue;

  // Custódia resolvida tenant-first: alvo de outra organização (ou inexistente) → pendência, sem escrita.
  const target = await resolveCustody(tx, tenantId, input, impound, piece, eventAt);
  if (target.kind === "orphan") return { kind: "orphan", piece };
  if (target.kind === "held") {
    return { kind: "blocked", piece, origin: null, snapshot: null, issue: custodyEpisodeIssue(input.sourceSystem, piece, target.issueClass) };
  }
  owners.set(piece.sourceRef, target.processId);

  let origin: HistoricalAttachmentOrigin;
  try {
    origin = await resolveHistoricalAttachmentOrigin(tx, tenantId, {
      historicalRecordId: target.historicalRecordId,
      sourceSystem: input.sourceSystem,
      sourceTable: piece.sourceTable,
      sourceKey: piece.sourceKey,
      sourceColumn: piece.sourceColumn,
      kind: piece.kind,
    });
  } catch (error) {
    if (error instanceof HistoricalAttachmentOriginError && error.code === "historical_attachment_source_system_mismatch") {
      return { kind: "blocked", piece, origin: null, snapshot: null, issue: sourceSystemMismatchIssue(input.sourceSystem, piece) };
    }
    throw error;
  }

  const snapshot = await readOriginSnapshot(tx, origin);
  const placement = legacyM02MediaPlacement(piece, target.processId);
  const seed = {
    historicalRecordId: target.historicalRecordId,
    processId: placement.process_id,
    stage: placement.stage,
    position: placement.position,
    kind: piece.kind,
    manifestRef: piece.sourceRef,
    importBatchId: input.importBatchId,
    actorUserId: input.actorUserId ?? null,
  };

  if (piece.status === "stored" && piece.bytes !== null && piece.checksumSha256 !== null) {
    const hashCheck = verifyLegacyM02MediaPieceHash({
      declaredSha256: declaredByRef.get(piece.sourceRef) ?? null,
      savedSha256: snapshot?.checksum_sha256 ?? null,
      computedSha256: piece.checksumSha256,
    });
    if (hashCheck.conflict) {
      // Falha fechado: a origem gravada fica intacta e a divergência vira pendência explícita.
      return { kind: "blocked", piece, origin, snapshot, issue: hashConflictIssue(input.sourceSystem, piece) };
    }
    const contentType = sniffMimeType(piece.bytes);
    if (contentType === undefined) throw new LegacyMediaIngestError("content_unrecognized");
    const objectKey = legacyAttachmentObjectKey(origin);
    const reservation = await reservePendingPieceOnTx(tx, {
      tenantId,
      origin,
      objectKey,
      checksumSha256: piece.checksumSha256,
      sizeBytes: piece.sizeBytes ?? piece.bytes.length,
      contentType,
      placement: seed,
      importBatchId: input.importBatchId,
      kind: piece.kind,
      manifestRef: piece.sourceRef,
      actorUserId: input.actorUserId ?? null,
    });
    if (reservation.outcome === "placement_divergence") {
      return { kind: "blocked", piece, origin, snapshot, issue: placementDivergenceIssue(input.sourceSystem, piece) };
    }
    if (reservation.outcome === "hash_divergence") {
      return { kind: "blocked", piece, origin, snapshot, issue: hashConflictIssue(input.sourceSystem, piece) };
    }
    if (reservation.outcome === "key_divergence") {
      return { kind: "blocked", piece, origin, snapshot, issue: objectConflictIssue(input.sourceSystem, piece) };
    }
    const decision = reservation.outcome === "replayed"
      ? "replayed"
      : decideStoredOutcome({ status: reservation.status, checksumSha256: reservation.checksumSha256 }, piece.checksumSha256);
    if (decision === "replayed") return { kind: "replayed", piece, origin, snapshot };
    return { kind: "write", piece, origin, snapshot, objectKey };
  }

  // Ausente / scan_failed / quarantine: a linha da origem nasce (ou é completada) com o estado e a colocação.
  const locked = await lockHistoricalAttachmentByOrigin(tx, origin, { ...seed, status: piece.status, contentType: null });
  if (locked.outcome === "placement_divergence") {
    return { kind: "blocked", piece, origin, snapshot, issue: placementDivergenceIssue(input.sourceSystem, piece) };
  }
  return { kind: "non_stored", piece, origin, snapshot, rowId: locked.id };
}

async function readOriginSnapshot(tx: Prisma.TransactionClient, origin: HistoricalAttachmentOrigin): Promise<RowSnapshot | null> {
  return tx.historicalAttachment.findFirst({
    where: {
      tenant_id: origin.tenantId,
      source_system: origin.sourceSystem,
      source_table: origin.sourceTable,
      source_key: origin.sourceKey,
      source_column: origin.sourceColumn,
      piece_role: origin.pieceRole,
    },
    select: SNAPSHOT_SELECT,
  });
}

/**
 * Paridade da fatia: o que cada decisão manda a linha mostrar × a releitura independente da linha por origem.
 * Peça com colocação completada (replay, escrita, estado não armazenado) também confere etapa, posição e dono.
 */
async function readMediaParity(
  tx: Prisma.TransactionClient,
  sourceSystem: string,
  decisions: readonly PieceDecision[],
  conflicted: ReadonlySet<string>,
  preserved: ReadonlySet<string>,
  owners: ReadonlyMap<string, string | null>,
) {
  const expected: M02ReconciliationRow[] = [];
  const observed: M02ReconciliationRow[] = [];
  for (const decision of decisions) {
    const piece = decision.piece;
    const sourceKeyRef = legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey);
    const hasOrigin = decision.kind !== "orphan" && decision.origin !== null;
    const row = hasOrigin ? await readOriginSnapshot(tx, decision.origin as HistoricalAttachmentOrigin) : null;
    const prior = decision.kind === "orphan" ? null : decision.snapshot;
    const ownerProcess = owners.get(piece.sourceRef) ?? null;

    let status: string | null = null;
    let checksum: string | null = null;
    let kind: string | null = null;
    let fillsPlacement = false;
    if (decision.kind === "write" && !conflicted.has(piece.sourceRef)) {
      status = "stored"; checksum = piece.checksumSha256; kind = piece.kind; fillsPlacement = true;
    } else if (decision.kind === "write") {
      status = prior?.status ?? "pending_ingestion"; checksum = piece.checksumSha256; kind = prior?.kind ?? piece.kind; fillsPlacement = true;
    } else if (decision.kind === "non_stored" && !preserved.has(piece.sourceRef)) {
      status = piece.status; checksum = piece.checksumSha256; kind = prior?.kind ?? piece.kind; fillsPlacement = true;
    } else if (decision.kind === "non_stored" || decision.kind === "replayed") {
      status = prior?.status ?? null; checksum = prior?.checksum_sha256 ?? null; kind = prior?.kind ?? null; fillsPlacement = true;
    } else if (decision.kind === "blocked" && decision.origin !== null) {
      status = prior?.status ?? null; checksum = prior?.checksum_sha256 ?? null; kind = prior?.kind ?? null;
    }
    const expectedFields: Record<string, unknown> = {
      "manifest.status": status,
      "manifest.checksum_sha256": checksum,
      "manifest.source_table": status === null ? null : piece.sourceTable,
      "manifest.source_column": status === null ? null : piece.sourceColumn,
      "manifest.kind": kind,
      "manifest.has_storage": status === "stored",
      "manifest.integrity_verified": status === "stored",
      "manifest.content_approved": status === "stored",
    };
    const actualFields: Record<string, unknown> = {
      "manifest.status": row?.status ?? null,
      "manifest.checksum_sha256": row?.checksum_sha256 ?? null,
      "manifest.source_table": row === null ? null : piece.sourceTable,
      "manifest.source_column": row === null ? null : piece.sourceColumn,
      "manifest.kind": row?.kind ?? null,
      "manifest.has_storage": row?.status === "stored" && row.storage_key !== null,
      "manifest.integrity_verified": row?.status === "stored" && row.integrity_verified_at !== null,
      "manifest.content_approved": row?.status === "stored" && row.content_check_approved_at !== null,
    };
    if (fillsPlacement) {
      expectedFields["manifest.stage"] = prior?.stage ?? piece.stage;
      expectedFields["manifest.position"] = prior?.position ?? piece.position;
      expectedFields["manifest.process_id"] = prior?.process_id ?? ownerProcess;
      actualFields["manifest.stage"] = row?.stage ?? null;
      actualFields["manifest.position"] = row?.position ?? null;
      actualFields["manifest.process_id"] = row?.process_id ?? null;
    }
    expected.push({ sourceTable: piece.sourceTable, sourceKeyRef, originRef: piece.sourceRef, fields: expectedFields });
    observed.push({ sourceTable: piece.sourceTable, sourceKeyRef, originRef: piece.sourceRef, fields: actualFields });
  }
  return reconcileM02MediaSlice(expected, observed);
}

type CustodyResolution =
  | { readonly kind: "owner"; readonly processId: string | null; readonly historicalRecordId: string | null }
  | { readonly kind: "orphan" }
  | { readonly kind: "held"; readonly issueClass: "no_unique_destination" | "ambiguous_destination" };

/**
 * Dono da peça. B-GRV-M02-15 (decisões do dono de 17/12 item 3 e de 18/12 item 4): a custódia vem com histórico por
 * evento/data, não estado congelado. A entrada datada da custódia aberta vira LEGACY_IMPORT assinado no processo; a
 * saída datada, no processo que já guarda a entrada da passagem. Com eventos do veículo na cadeia, o dono é a passagem
 * que contém o instante da peça (fechar depois não troca o dono); sem eventos, vale a custódia como o legado a mostra.
 */
async function resolveCustody(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  impound: PrismaImpoundRepository,
  piece: PlannedLegacyM02MediaPiece,
  eventAt: Date,
): Promise<CustodyResolution> {
  let legacy: { readonly processId: string | null; readonly historicalRecordId: string | null } | null = null;
  if (piece.custody.kind === "open") {
    const process = await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: piece.custody.processId }, select: { id: true, yard_id: true } });
    legacy = process === null || (input.requireProvenYard && !process.yard_id)
      ? null
      : { processId: process.id, historicalRecordId: null };
  } else if (piece.custody.kind === "closed") {
    const record = await tx.historicalRecord.findFirst({ where: { tenant_id: tenantId, id: piece.custody.historicalRecordId }, select: { id: true } });
    legacy = record === null ? null : { processId: null, historicalRecordId: record.id };
  }

  if (input.requireProvenYard && legacy?.historicalRecordId &&
      !await hasExactHistoricalYard(tx, tenantId, legacy.historicalRecordId)) legacy = null;

  const episode = piece.episode;
  if (legacy !== null && legacy.processId !== null && episode.enteredAt !== null) {
    await appendLegacyCustodyEvent(impound, tenantId, input, piece, legacy.processId, "ENTRY", episode.enteredAt);
  }
  let events = await readLegacyCustodyEvents(tx, tenantId, input.sourceSystem, episode.vehicleSourceKey);
  if (episode.exitedAt !== null) {
    const holders = new Set(
      events
        .filter((event) => event.episodeSourceKey === episode.sourceKey && event.legacyEventType === "ENTRY")
        .map((event) => event.processId),
    );
    if (holders.size > 1) return { kind: "held", issueClass: "ambiguous_destination" };
    const [holder] = [...holders];
    if (holder !== undefined && (!input.requireProvenYard ||
        await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: holder, yard_id: { not: null } }, select: { id: true } }))) {
      const outcome = await appendLegacyCustodyEvent(impound, tenantId, input, piece, holder, "EXIT", episode.exitedAt);
      if (outcome === "created") events = await readLegacyCustodyEvents(tx, tenantId, input.sourceSystem, episode.vehicleSourceKey);
    }
  }

  // Sem evento assinado do veículo: regra legada (a custódia mostrada na peça), sem cadeia.
  if (events.length === 0) return legacy === null ? { kind: "orphan" } : { kind: "owner", ...legacy };

  // Com eventos: a passagem que contém o instante da peça. O processo vem de `custody_events` da própria organização
  // (predicado tenant-first + RLS; a FK composta (tenant_id, process_id) garante o dono).
  const picked = pickLegacyCustodyEpisodeAt(episodesFromEvents(events), eventAt);
  if (picked.kind === "ambiguous") return { kind: "held", issueClass: "ambiguous_destination" };
  if (picked.kind === "none") return { kind: "held", issueClass: "no_unique_destination" };
  if (input.requireProvenYard && !await tx.impoundProcess.findFirst({
    where: { tenant_id: tenantId, id: picked.episode.processId, yard_id: { not: null } },
    select: { id: true },
  })) return { kind: "held", issueClass: "no_unique_destination" };
  return { kind: "owner", processId: picked.episode.processId, historicalRecordId: null };
}

async function hasExactHistoricalYard(tx: Prisma.TransactionClient, tenantId: string, recordId: string): Promise<boolean> {
  const yards = await tx.historicalLink.findMany({
    where: {
      tenant_id: tenantId,
      historical_record_id: recordId,
      target_entity_type: "Yard",
      relation: "record_yard",
      match_confidence: "exact",
    },
    select: { target_entity_id: true },
    take: 2,
  });
  return yards.length === 1 && await tx.yard.count({ where: { tenant_id: tenantId, id: yards[0]!.target_entity_id } }) === 1;
}

async function appendLegacyCustodyEvent(
  impound: PrismaImpoundRepository,
  tenantId: string,
  input: ApplyLegacyM02MediaInput,
  piece: PlannedLegacyM02MediaPiece,
  processId: string,
  legacyEventType: "ENTRY" | "EXIT",
  occurredAt: Date,
): Promise<"created" | "existing"> {
  const { outcome } = await impound.appendLegacyImportEventOnce({
    tenantId,
    processId,
    sourceSystem: input.sourceSystem,
    episodeSourceKey: piece.episode.sourceKey,
    vehicleSourceKey: piece.episode.vehicleSourceKey,
    legacyEventType,
    occurredAt,
    actorId: input.actorUserId ?? null,
  });
  return outcome;
}

/**
 * R4: funde, na passada, as pendências com a mesma chave (tabela + origem + código) num rascunho só; os
 * motivos se unem por `;`, sem repetição, na ordem de chegada. Pura.
 */
export function mergeLegacyM02MediaIssueDrafts(drafts: readonly LegacyImportIssueDraft[]): LegacyImportIssueDraft[] {
  const merged = new Map<string, { readonly draft: LegacyImportIssueDraft; readonly reason: string }>();
  for (const draft of drafts) {
    const key = JSON.stringify([draft.sourceTable, draft.sourceKeyRef, draft.issueCode]);
    const entry = merged.get(key) ?? { draft, reason: "" };
    merged.set(key, { draft: entry.draft, reason: mergeLegacyImportIssueReasons(entry.reason, draft.reason) });
  }
  return [...merged.values()].map(({ draft, reason }) => ({ ...draft, reason }));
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

/** B-GRV-M02-15 (E-CX-06) — peça sem instante válido: retida para revisão, motivo determinístico. */
function undatedCustodyIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "ORPHAN_PARENT",
    severity: "review",
    reason: `${piece.sourceColumn}:custody_event_undated`,
  };
}

/** B-GRV-M02-15 — o instante da peça não cai em exatamente uma passagem da cadeia: retida, sem escrita. */
function custodyEpisodeIssue(
  sourceSystem: string,
  piece: PlannedLegacyM02MediaPiece,
  issueClass: "no_unique_destination" | "ambiguous_destination",
): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "ORPHAN_PARENT",
    severity: "review",
    reason: `${piece.sourceColumn}:${issueClass}`,
  };
}

/** E3: registro já cadastrado com OUTRO sistema de origem para a mesma tabela e chave — nada é gravado. */
function sourceSystemMismatchIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "ORPHAN_PARENT",
    severity: "review",
    reason: `${piece.sourceColumn}:source_system_mismatch`,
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

/** Colocação (processo, etapa ou posição) diferente da já gravada: a peça fica retida e a linha intacta. */
function placementDivergenceIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason: `${piece.sourceColumn}:placement_divergence`,
  };
}

/** R6: o objeto da chave de identidade existe com bytes diferentes (ou não se prova): linha `pending`, sem `stored`. */
function objectConflictIssue(sourceSystem: string, piece: PlannedLegacyM02MediaPiece): LegacyImportIssueDraft {
  return {
    sourceTable: piece.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(sourceSystem, piece.sourceTable, piece.sourceKey),
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason: `${piece.sourceColumn}:object_conflict`,
  };
}
