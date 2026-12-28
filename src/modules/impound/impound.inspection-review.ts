// B-LEG-M02-09 — fila de conferência de vistorias e fotos (Análise de Veículos em Pátio, modo F do velho).
//
// Lógica PURA: recebe os processos em pátio e os fatos já lidos do banco (vistoria, fotos armazenadas, conjuntos
// obrigatórios do perfil, documento de remoção) e devolve linhas, resumo e recorte por pátio. A contagem sai
// SÓ do metadado verificado e armazenado (status=stored, não apagado), nunca do que o cliente diz. "Completo"
// usa o MESMO predicado I3 da guarda de custódia (isIntakeComplete), sem regra paralela.

import { isIntakeComplete, resolveRequiredPhotoSets } from "./impound.intake.js";
import type { IntakeInspection } from "./impound.intake.types.js";
import type { ImpoundProcess } from "./impound.types.js";
import { ImpoundError } from "./impound.types.js";
import { optionalString, parseOffset, parseOptionalUuid, parseSortDir } from "./impound.validators.js";

export const INSPECTION_REVIEW_FILTERS = [
  "all",
  "without_entry_photos",
  "inspection_incomplete",
  "without_removal_document",
  "complete",
] as const;
export type InspectionReviewFilter = (typeof INSPECTION_REVIEW_FILTERS)[number];

export const INSPECTION_REVIEW_SORTS = ["pending", "entered_at", "plate", "entry_photos", "exit_photos"] as const;
export type InspectionReviewSort = (typeof INSPECTION_REVIEW_SORTS)[number];

// Teto de processos lidos numa consulta. Acima dele a resposta marca `truncated` (a tela avisa); o pátio real do
// velho fica muito abaixo disso.
export const INSPECTION_REVIEW_MAX_PROCESSES = 5000;

export type InspectionReviewPhotoFact = {
  readonly stage: string;
  readonly position: string;
};

// Fatos de UM processo, lidos pelo repositório dentro da organização do ator.
export type InspectionReviewFacts = {
  readonly processId: string;
  readonly inspection?: IntakeInspection;
  // Só fotos com status=stored e não apagadas.
  readonly photos: readonly InspectionReviewPhotoFact[];
  readonly profileRequiredSets: readonly string[] | null;
  // Documento de remoção (T.R.V.) anexado e armazenado.
  readonly hasRemovalDocument: boolean;
  readonly yardName?: string;
  readonly vehicleTypeName?: string;
  readonly vehicleInspectionType?: string;
};

export type InspectionState = "missing" | "pending" | "complete";

export type InspectionReviewRow = {
  readonly process: ImpoundProcess;
  readonly yardName?: string;
  readonly vehicleTypeName?: string;
  readonly entryPhotos: {
    readonly stored: number;
    readonly requiredSets: readonly string[];
    readonly presentSets: readonly string[];
    readonly missingSets: readonly string[];
  };
  readonly exitPhotos: { readonly stored: number };
  readonly inspectionState: InspectionState;
  // Predicado I3 (dados mínimos + conclusão marcada + todos os conjuntos obrigatórios com foto).
  readonly intakeComplete: boolean;
  readonly hasRemovalDocument: boolean;
  // Vistoria completa E documento de remoção anexado.
  readonly complete: boolean;
};

export type InspectionReviewSummary = {
  readonly total: number;
  readonly withoutEntryPhotos: number;
  readonly inspectionIncomplete: number;
  readonly withoutRemovalDocument: number;
  readonly complete: number;
};

export type InspectionReviewYardSlice = {
  readonly yardId?: string;
  readonly yardName?: string;
  readonly total: number;
  readonly complete: number;
};

export function buildInspectionReviewRow(process: ImpoundProcess, facts: InspectionReviewFacts | undefined): InspectionReviewRow {
  const photos = facts?.photos ?? [];
  const entry = photos.filter((photo) => photo.stage === "ENTRY");
  const exit = photos.filter((photo) => photo.stage === "EXIT");
  const requiredSets = resolveRequiredPhotoSets(facts?.profileRequiredSets ?? null, facts?.vehicleInspectionType);
  const storedSets = [...new Set(entry.map((photo) => photo.position.toUpperCase()))];
  const stored = new Set(storedSets);
  const presentSets = requiredSets.filter((code) => stored.has(code));
  const missingSets = requiredSets.filter((code) => !stored.has(code));
  const inspection = facts?.inspection;
  const intakeComplete = isIntakeComplete(inspection, storedSets, requiredSets);
  const inspectionState: InspectionState = inspection === undefined ? "missing" : intakeComplete ? "complete" : "pending";
  const hasRemovalDocument = facts?.hasRemovalDocument ?? false;
  return {
    process,
    ...(facts?.yardName !== undefined ? { yardName: facts.yardName } : {}),
    ...(facts?.vehicleTypeName !== undefined ? { vehicleTypeName: facts.vehicleTypeName } : {}),
    entryPhotos: { stored: entry.length, requiredSets: [...requiredSets], presentSets, missingSets },
    exitPhotos: { stored: exit.length },
    inspectionState,
    intakeComplete,
    hasRemovalDocument,
    complete: intakeComplete && hasRemovalDocument,
  };
}

export function matchesInspectionReviewFilter(row: InspectionReviewRow, filter: InspectionReviewFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "without_entry_photos":
      return row.entryPhotos.stored === 0;
    case "inspection_incomplete":
      return !row.intakeComplete;
    case "without_removal_document":
      return !row.hasRemovalDocument;
    case "complete":
      return row.complete;
  }
}

export function summarizeInspectionReview(rows: readonly InspectionReviewRow[]): InspectionReviewSummary {
  return {
    total: rows.length,
    withoutEntryPhotos: rows.filter((row) => matchesInspectionReviewFilter(row, "without_entry_photos")).length,
    inspectionIncomplete: rows.filter((row) => matchesInspectionReviewFilter(row, "inspection_incomplete")).length,
    withoutRemovalDocument: rows.filter((row) => matchesInspectionReviewFilter(row, "without_removal_document")).length,
    complete: rows.filter((row) => matchesInspectionReviewFilter(row, "complete")).length,
  };
}

export function sliceInspectionReviewByYard(rows: readonly InspectionReviewRow[]): readonly InspectionReviewYardSlice[] {
  const slices = new Map<string, { yardId?: string; yardName?: string; total: number; complete: number }>();
  for (const row of rows) {
    const key = row.process.yardId ?? "";
    const current = slices.get(key) ?? {
      ...(row.process.yardId !== undefined ? { yardId: row.process.yardId } : {}),
      ...(row.yardName !== undefined ? { yardName: row.yardName } : {}),
      total: 0,
      complete: 0,
    };
    current.total += 1;
    if (row.complete) current.complete += 1;
    slices.set(key, current);
  }
  return [...slices.values()].sort((left, right) =>
    (left.yardName ?? "￿").localeCompare(right.yardName ?? "￿", "pt-BR") || (left.yardId ?? "").localeCompare(right.yardId ?? ""),
  );
}

// Peso da pendência: conjuntos obrigatórios que faltam + vistoria não concluída + falta do documento de remoção.
export function pendingWeight(row: InspectionReviewRow): number {
  return row.entryPhotos.missingSets.length + (row.intakeComplete ? 0 : 1) + (row.hasRemovalDocument ? 0 : 1);
}

function enteredAtMs(row: InspectionReviewRow): number {
  return (row.process.enteredAt ?? row.process.createdAt).getTime();
}

export function sortInspectionReviewRows(
  rows: readonly InspectionReviewRow[],
  sort: InspectionReviewSort,
  dir: "asc" | "desc" | undefined,
): readonly InspectionReviewRow[] {
  const sign = dir === "desc" ? -1 : 1;
  const tieBreak = (left: InspectionReviewRow, right: InspectionReviewRow): number => left.process.id.localeCompare(right.process.id);
  const compare = (left: InspectionReviewRow, right: InspectionReviewRow): number => {
    switch (sort) {
      case "pending": {
        // Padrão: incompletos primeiro, o que mais falta primeiro, a entrada mais antiga primeiro.
        const byComplete = Number(left.complete) - Number(right.complete);
        if (byComplete !== 0) return byComplete;
        const byWeight = pendingWeight(right) - pendingWeight(left);
        if (byWeight !== 0) return byWeight;
        return enteredAtMs(left) - enteredAtMs(right) || tieBreak(left, right);
      }
      case "entered_at":
        return sign * (enteredAtMs(left) - enteredAtMs(right)) || tieBreak(left, right);
      case "plate":
        return sign * (left.process.vehiclePlate ?? "").localeCompare(right.process.vehiclePlate ?? "", "pt-BR") || tieBreak(left, right);
      case "entry_photos":
        return sign * (left.entryPhotos.stored - right.entryPhotos.stored) || tieBreak(left, right);
      case "exit_photos":
        return sign * (left.exitPhotos.stored - right.exitPhotos.stored) || tieBreak(left, right);
    }
  };
  return [...rows].sort(compare);
}

export type InspectionReviewResult = {
  readonly items: readonly InspectionReviewRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly filter: InspectionReviewFilter;
  // Resumo do recorte (busca + pátio), ANTES do filtro do indicador: os números dos indicadores não mudam quando
  // um indicador é clicado.
  readonly summary: InspectionReviewSummary;
  // Proporção de completos por pátio, sobre a busca (sem o filtro de pátio nem do indicador).
  readonly byYard: readonly InspectionReviewYardSlice[];
  readonly truncated: boolean;
  readonly generatedAt: Date;
};

export type InspectionReviewQuery = {
  readonly filter: InspectionReviewFilter;
  readonly sort: InspectionReviewSort;
  readonly sortDir?: "asc" | "desc";
  readonly yardId?: string;
  readonly limit: number;
  readonly offset: number;
};

// Monta a resposta inteira a partir do universo (processos em pátio já recortados por escopo e busca) e dos fatos.
export function buildInspectionReview(
  universe: readonly ImpoundProcess[],
  facts: readonly InspectionReviewFacts[],
  query: InspectionReviewQuery,
  truncated: boolean,
  now: Date,
): InspectionReviewResult {
  const factsByProcess = new Map(facts.map((fact) => [fact.processId, fact] as const));
  const rows = universe.map((process) => buildInspectionReviewRow(process, factsByProcess.get(process.id)));
  const byYard = sliceInspectionReviewByYard(rows);
  const inYard = query.yardId === undefined ? rows : rows.filter((row) => row.process.yardId === query.yardId);
  const summary = summarizeInspectionReview(inYard);
  const filtered = sortInspectionReviewRows(
    inYard.filter((row) => matchesInspectionReviewFilter(row, query.filter)),
    query.sort,
    query.sortDir,
  );
  return {
    items: filtered.slice(query.offset, query.offset + query.limit),
    total: filtered.length,
    limit: query.limit,
    offset: query.offset,
    filter: query.filter,
    summary,
    byYard,
    truncated,
    generatedAt: now,
  };
}

// Página da fila: padrão 25; até 1000 para a exportação da lista filtrada.
export const INSPECTION_REVIEW_DEFAULT_LIMIT = 25;
export const INSPECTION_REVIEW_MAX_LIMIT = 1000;

export function parseInspectionReviewQuery(raw: Record<string, unknown>): InspectionReviewQuery {
  const filterRaw = optionalString(raw.filter);
  const filter = (filterRaw ?? "all").toLowerCase();
  if (!(INSPECTION_REVIEW_FILTERS as readonly string[]).includes(filter)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_filter", `filter must be one of: ${INSPECTION_REVIEW_FILTERS.join(", ")}.`);
  }
  const sortRaw = optionalString(raw.sort_by ?? raw.sortBy);
  const sort = (sortRaw ?? "pending").toLowerCase();
  if (!(INSPECTION_REVIEW_SORTS as readonly string[]).includes(sort)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_sort_by", `sort_by must be one of: ${INSPECTION_REVIEW_SORTS.join(", ")}.`);
  }
  const limitRaw = raw.limit;
  let limit = INSPECTION_REVIEW_DEFAULT_LIMIT;
  if (limitRaw !== undefined && limitRaw !== null && limitRaw !== "") {
    const parsed = Number.parseInt(String(limitRaw), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > INSPECTION_REVIEW_MAX_LIMIT) {
      throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_limit", `limit must be between 1 and ${INSPECTION_REVIEW_MAX_LIMIT}.`);
    }
    limit = parsed;
  }
  const sortDir = parseSortDir(raw.sort_dir ?? raw.sortDir);
  const yardId = parseOptionalUuid(raw.yard_id ?? raw.yardId, "yardId");
  return {
    filter: filter as InspectionReviewFilter,
    sort: sort as InspectionReviewSort,
    ...(sortDir !== undefined ? { sortDir } : {}),
    ...(yardId !== undefined ? { yardId } : {}),
    limit,
    offset: parseOffset(raw.offset),
  };
}
