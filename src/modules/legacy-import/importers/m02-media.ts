// B-LEG-M02-15b — planejador PURO do acervo de mídia M02 (fatia 15b). Monta o manifesto por peça:
// referência opaca de origem, origem/tabela/coluna, custódia (aberta) ou histórico (encerrado), etapa,
// posição, hash SHA-256, tamanho e status. Consome os bytes pela interface de cópia privada do M14
// (`LegacyM02MediaPrivateCopy`); na virada o M14 implementa sobre a cópia privada (pasta/S3/blob).
// Não abre banco, não grava nada, não busca serviço externo. Posição sem arquivo fica AUSENTE
// (`missing`), nunca `stored`; `scan_failed`/`pending_review`/corrompido nunca ficam `stored` (A7).
// Divergência entre contador/nome/arquivo físico vira `LegacyImportIssue` explícita; o contador legado
// nunca vira prova de arquivo. O vocabulário de etapa/posição é IMPORTADO do impound, não copiado.

import { createHash } from "node:crypto";

import {
  AUXILIARY_PHOTO_POSITIONS,
  ENTRY_PHOTO_POSITIONS,
  EXIT_PHOTO_POSITIONS,
  PHOTO_STAGES,
  type PhotoStage,
} from "../../impound/impound.intake.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { parseLegacyCustodyInstant } from "./legacy-custody-timeline.js";

export type LegacyM02MediaKind = "photo" | "signature" | "pdf" | "dfe_link";

export type LegacyM02MediaCustody =
  | { readonly kind: "open"; readonly processId: string }
  | { readonly kind: "closed"; readonly historicalRecordId: string }
  | { readonly kind: "unresolved" };

export type LegacyM02MediaLegacyStatus = "ok" | "scan_failed" | "pending_review" | "corrupt";

/**
 * B-GRV-M02-15 — a passagem do legado a que a peça pertence, como o legado a mostra: chave da passagem, chave do
 * veículo e os instantes (ISO UTC) de entrada e saída, quando existem. A entrada e a saída datadas viram eventos
 * LEGACY_IMPORT assinados na cadeia do ERP; instante nulo não vira evento.
 */
export type LegacyM02MediaEpisodeInput = {
  readonly sourceKey: string;
  readonly vehicleSourceKey: string;
  readonly enteredAt: string | null;
  readonly exitedAt: string | null;
};

export type PlannedLegacyM02MediaEpisode = {
  readonly sourceKey: string;
  readonly vehicleSourceKey: string;
  readonly enteredAt: Date | null;
  readonly exitedAt: Date | null;
};

export type LegacyM02MediaPieceInput = {
  /** Referência opaca de origem (nunca path/bucket/key/URL antiga do legado). */
  readonly sourceRef: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly sourceColumn: string;
  readonly kind: LegacyM02MediaKind;
  readonly stage: PhotoStage;
  readonly position: string;
  readonly custody: LegacyM02MediaCustody;
  /** B-GRV-M02-15 — instante da peça no legado (ISO UTC). Nulo ou inválido = sem data: a peça fica retida. */
  readonly eventAt: string | null;
  readonly episode: LegacyM02MediaEpisodeInput;
  readonly legacyStatus?: LegacyM02MediaLegacyStatus;
  /** Hash declarado pelo manifesto da cópia privada, quando existe; divergência falha fechado. */
  readonly declaredSha256?: string | null;
};

export type LegacyM02MediaCounterInput = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  /** Coluna-contadora do legado (ex.: ve_qnt_foto_docto); prefixo das colunas de posição do grupo. */
  readonly column: string;
  readonly declared: number;
  /** Custódia declarada para o contador; sem ela, a observação herda a custódia da primeira peça da origem. */
  readonly custody?: LegacyM02MediaCustody;
};

/** Porta da cópia privada do M14: bytes por referência opaca; null = arquivo ausente. */
export interface LegacyM02MediaPrivateCopy {
  readPiece(input: { readonly sourceRef: string }): Promise<Buffer | null>;
}

export type PlannedLegacyM02MediaStatus = "stored" | "missing" | "scan_failed" | "quarantine";

export type PlannedLegacyM02MediaPiece = {
  readonly sourceRef: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly sourceColumn: string;
  readonly kind: LegacyM02MediaKind;
  readonly stage: PhotoStage;
  readonly position: string;
  readonly custody: LegacyM02MediaCustody;
  readonly eventAt: Date | null;
  readonly episode: PlannedLegacyM02MediaEpisode;
  readonly status: PlannedLegacyM02MediaStatus;
  readonly checksumSha256: string | null;
  readonly sizeBytes: number | null;
  /** Bytes só em memória, para o executor verificar e guardar; nunca no relacional. */
  readonly bytes: Buffer | null;
};

export type LegacyM02MediaCounters = {
  readonly total: number;
  readonly stored: number;
  readonly absent: number;
  readonly held: number;
};

export type LegacyM02MediaCounterObservation = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly column: string;
  readonly declared: number;
  readonly found: number;
  readonly custody: LegacyM02MediaCustody | null;
};

export type LegacyM02MediaPlan = {
  readonly pieces: readonly PlannedLegacyM02MediaPiece[];
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly counters: LegacyM02MediaCounters;
  readonly counterObservations: readonly LegacyM02MediaCounterObservation[];
};

export type LegacyM02MediaPlanInput = {
  readonly sourceSystem: string;
  readonly pieces: readonly LegacyM02MediaPieceInput[];
  readonly counters?: readonly LegacyM02MediaCounterInput[];
  readonly copy: LegacyM02MediaPrivateCopy;
};

const MEDIA_KINDS: ReadonlySet<string> = new Set(["photo", "signature", "pdf", "dfe_link"]);
const LEGACY_STATUSES: ReadonlySet<string> = new Set(["ok", "scan_failed", "pending_review", "corrupt"]);
const SHA256 = /^[a-f0-9]{64}$/;

const POSITIONS_BY_STAGE: Readonly<Record<PhotoStage, ReadonlySet<string>>> = {
  ENTRY: new Set(ENTRY_PHOTO_POSITIONS),
  EXIT: new Set(EXIT_PHOTO_POSITIONS),
  DOCUMENTS: new Set(AUXILIARY_PHOTO_POSITIONS),
  REPAIRS: new Set(AUXILIARY_PHOTO_POSITIONS),
};

function assertNonBlank(value: string, field: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`legacy_m02_media_${field}_required`);
}

function validatePiece(piece: LegacyM02MediaPieceInput): void {
  assertNonBlank(piece.sourceRef, "source_ref");
  assertNonBlank(piece.sourceTable, "source_table");
  assertNonBlank(piece.sourceKey, "source_key");
  assertNonBlank(piece.sourceColumn, "source_column");
  if (!MEDIA_KINDS.has(piece.kind)) throw new Error(`legacy_m02_media_kind_invalid:${piece.kind}`);
  if (!(PHOTO_STAGES as readonly string[]).includes(piece.stage)) {
    throw new Error(`legacy_m02_media_stage_invalid:${piece.stage}`);
  }
  if (!POSITIONS_BY_STAGE[piece.stage].has(piece.position)) {
    throw new Error(`legacy_m02_media_position_invalid:${piece.stage}:${piece.position}`);
  }
  if (piece.custody.kind === "open") assertNonBlank(piece.custody.processId, "process_id");
  else if (piece.custody.kind === "closed") assertNonBlank(piece.custody.historicalRecordId, "historical_record_id");
  else if (piece.custody.kind !== "unresolved") throw new Error("legacy_m02_media_custody_invalid");
  // B-GRV-M02-15 — a passagem é obrigatória; instante de passagem presente tem de ser válido e a saída não antecede a
  // entrada. O instante da PEÇA não é validado aqui: sem data, a peça é retida pelo executor (decisão do dono, item 5).
  if (typeof piece.episode !== "object" || piece.episode === null) throw new Error("legacy_m02_media_episode_required");
  if (typeof piece.episode.sourceKey !== "string" || piece.episode.sourceKey.trim() === "") throw new Error("legacy_m02_media_episode_required");
  if (typeof piece.episode.vehicleSourceKey !== "string" || piece.episode.vehicleSourceKey.trim() === "") {
    throw new Error("legacy_m02_media_episode_required");
  }
  const enteredAt = episodeInstant(piece.episode.enteredAt);
  const exitedAt = episodeInstant(piece.episode.exitedAt);
  if (enteredAt !== null && exitedAt !== null && exitedAt < enteredAt) throw new Error("legacy_m02_media_episode_instant_invalid");
  if (piece.legacyStatus !== undefined && !LEGACY_STATUSES.has(piece.legacyStatus)) {
    throw new Error(`legacy_m02_media_legacy_status_invalid:${piece.legacyStatus}`);
  }
  if (piece.declaredSha256 !== undefined && piece.declaredSha256 !== null && !SHA256.test(piece.declaredSha256)) {
    throw new Error("legacy_m02_media_declared_sha256_invalid");
  }
}

function episodeInstant(value: string | null): Date | null {
  if (value === null) return null;
  const parsed = parseLegacyCustodyInstant(value);
  if (parsed === null) throw new Error("legacy_m02_media_episode_instant_invalid");
  return parsed;
}

function plannedEpisode(episode: LegacyM02MediaEpisodeInput): PlannedLegacyM02MediaEpisode {
  return {
    sourceKey: episode.sourceKey.trim(),
    vehicleSourceKey: episode.vehicleSourceKey.trim(),
    enteredAt: episodeInstant(episode.enteredAt),
    exitedAt: episodeInstant(episode.exitedAt),
  };
}

function classify(
  piece: LegacyM02MediaPieceInput,
  bytes: Buffer | null,
): { readonly status: PlannedLegacyM02MediaStatus; readonly issueClass: string | null } {
  if (bytes === null) return { status: "missing", issueClass: "absent" };
  if (piece.legacyStatus === "scan_failed") return { status: "scan_failed", issueClass: "scan_failed" };
  if (piece.legacyStatus === "pending_review") return { status: "quarantine", issueClass: "pending_review" };
  if (piece.legacyStatus === "corrupt") return { status: "scan_failed", issueClass: "corrupt" };
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (piece.declaredSha256 !== undefined && piece.declaredSha256 !== null && piece.declaredSha256 !== checksum) {
    return { status: "scan_failed", issueClass: "hash_divergence" };
  }
  return { status: "stored", issueClass: null };
}

export function assertLegacyM02MediaPieces(pieces: readonly LegacyM02MediaPieceInput[]): void {
  const seenRefs = new Set<string>();
  for (const piece of pieces) {
    validatePiece(piece);
    if (seenRefs.has(piece.sourceRef)) throw new Error("legacy_m02_media_duplicate_source_ref");
    seenRefs.add(piece.sourceRef);
  }
}

export async function planLegacyM02Media(input: LegacyM02MediaPlanInput): Promise<LegacyM02MediaPlan> {
  assertNonBlank(input.sourceSystem, "source_system");
  assertLegacyM02MediaPieces(input.pieces);
  const pieces: PlannedLegacyM02MediaPiece[] = [];

  // Devolve a custódia da primeira peça da mesma origem, ou null. Fechamento sobre `pieces` para manter
  // a âncora literal da M44 (chamada com dois argumentos).
  function custodyOfOrigin(sourceTable: string, sourceKey: string): LegacyM02MediaCustody | null {
    const piece = pieces.find((candidate) => candidate.sourceTable === sourceTable && candidate.sourceKey === sourceKey);
    return piece === undefined ? null : piece.custody;
  }

  const issueReasons = new Map<string, { readonly draft: Omit<LegacyImportIssueDraft, "reason">; readonly reasons: string[] }>();
  const addIssue = (piece: LegacyM02MediaPieceInput, issueClass: string): void => {
    const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, piece.sourceTable, piece.sourceKey);
    const key = `${piece.sourceTable}\n${sourceKeyRef}\nMISSING_MEDIA`;
    const entry = issueReasons.get(key) ?? {
      draft: { sourceTable: piece.sourceTable, sourceKeyRef, issueCode: "MISSING_MEDIA", severity: "review" },
      reasons: [],
    };
    entry.reasons.push(`${piece.sourceColumn}:${issueClass}`);
    issueReasons.set(key, entry);
  };

  for (const piece of input.pieces) {
    const bytes = piece.custody.kind === "unresolved" ? null : await input.copy.readPiece({ sourceRef: piece.sourceRef });
    const { status, issueClass } = classify(piece, bytes);
    const checksumSha256 = bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
    pieces.push({
      sourceRef: piece.sourceRef,
      sourceTable: piece.sourceTable,
      sourceKey: piece.sourceKey,
      sourceColumn: piece.sourceColumn,
      kind: piece.kind,
      stage: piece.stage,
      position: piece.position,
      custody: piece.custody,
      eventAt: parseLegacyCustodyInstant(piece.eventAt),
      episode: plannedEpisode(piece.episode),
      status,
      checksumSha256,
      sizeBytes: bytes === null ? null : bytes.length,
      bytes,
    });
    if (issueClass !== null && piece.custody.kind !== "unresolved") addIssue(piece, issueClass);
  }

  // Contador legado × arquivo físico: divergência vira pendência; o contador nunca vira prova.
  const counterObservations: LegacyM02MediaCounterObservation[] = [];
  for (const counter of input.counters ?? []) {
    assertNonBlank(counter.column, "counter_column");
    if (!Number.isSafeInteger(counter.declared) || counter.declared < 0) {
      throw new Error(`legacy_m02_media_counter_invalid:${counter.column}`);
    }
    const physical = pieces.filter(
      (piece) =>
        piece.sourceTable === counter.sourceTable &&
        piece.sourceKey === counter.sourceKey &&
        piece.sourceColumn.startsWith(counter.column) &&
        piece.bytes !== null,
    ).length;
    counterObservations.push({ sourceTable: counter.sourceTable, sourceKey: counter.sourceKey, column: counter.column, declared: counter.declared, found: physical, custody: counter.custody ?? custodyOfOrigin(counter.sourceTable, counter.sourceKey) });
    if (physical !== counter.declared) {
      const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, counter.sourceTable, counter.sourceKey);
      const key = `${counter.sourceTable}\n${sourceKeyRef}\nMISSING_MEDIA`;
      const entry = issueReasons.get(key) ?? {
        draft: { sourceTable: counter.sourceTable, sourceKeyRef, issueCode: "MISSING_MEDIA", severity: "review" },
        reasons: [],
      };
      entry.reasons.push(`${counter.column}:counter_divergence:declared=${counter.declared}:physical=${physical}`);
      issueReasons.set(key, entry);
    }
  }

  const issues: LegacyImportIssueDraft[] = [...issueReasons.values()].map(({ draft, reasons }) => ({
    ...draft,
    reason: reasons.join(";"),
  }));

  const stored = pieces.filter((piece) => piece.status === "stored").length;
  const absent = pieces.filter((piece) => piece.status === "missing").length;
  const held = pieces.filter((piece) => piece.status === "scan_failed" || piece.status === "quarantine").length;
  return { pieces, issues, counters: { total: pieces.length, stored, absent, held }, counterObservations };
}