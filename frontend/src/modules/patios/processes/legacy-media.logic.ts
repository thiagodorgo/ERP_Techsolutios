// B-LEG-M02-15 15c — leitura das fotos e documentos da vistoria antiga. Só o que a tela mostra sai da resposta; o nome da
// coluna de origem vira rótulo (contadores) e nunca chega à tela.

import { legacyPhotoLabel, legacyPhotoSide, type LegacyPhotoStage } from "./legacy-photos.logic";

export type LegacyMediaStage = LegacyPhotoStage | "DOCUMENTS" | "NONE";

export type LegacyMediaPiece = {
  readonly id: string;
  readonly kind: string;
  readonly stage: LegacyMediaStage;
  readonly position: string;
  readonly available: boolean;
  /** Rótulo de quem não abre: o texto do servidor, ou o estado em português. */
  readonly pendingLabel: string;
};

export type LegacyMediaCounter = { readonly label: string; readonly declared: number; readonly found: number };
export type LegacyMedia = { readonly pieces: readonly LegacyMediaPiece[]; readonly counters: readonly LegacyMediaCounter[] };

export const LEGACY_MEDIA_STAGE_LABELS: Readonly<Record<LegacyMediaStage, string>> = {
  ENTRY: "Entrada",
  EXIT: "Saída",
  REPAIRS: "Reparos",
  DOCUMENTS: "Documentos",
  NONE: "Sem etapa",
};

const COUNTER_LABELS: Readonly<Record<string, string>> = {
  ve_qnt_foto_docto: "Fotos de documentos",
  ve_qnt_foto_reparo: "Fotos de reparos",
  vef_nome_foto_adicional: "Fotos adicionais",
  vef_nome_foto_docto: "Fotos de documentos",
  vef_nome_foto_reparo: "Fotos de reparos",
};

export const isLegacyDocument = (piece: Pick<LegacyMediaPiece, "kind">) => piece.kind === "pdf" || piece.kind === "dfe_link";

export function legacyMediaLabel(piece: Pick<LegacyMediaPiece, "kind" | "stage" | "position">): string {
  const { kind, stage, position } = piece;
  if (kind === "signature") return "Assinatura";
  if (kind === "dfe_link") return "Documento fiscal";
  if (stage === "EXIT" && position === "RELEASE_DOCUMENT") return "Documento de liberação";
  const number = /^PHOTO_(\d{2})$/.exec(position)?.[1];
  if (stage === "DOCUMENTS" && number) return `Documento ${Number(number)}`;
  if (stage === "ENTRY" || stage === "EXIT" || stage === "REPAIRS") return legacyPhotoLabel(stage, position);
  return kind === "pdf" ? "Documento" : "Arquivo";
}

export function legacyMediaSide(piece: Pick<LegacyMediaPiece, "kind" | "stage" | "position">) {
  if (piece.kind !== "photo" || piece.stage === "DOCUMENTS" || piece.stage === "NONE") return null;
  return legacyPhotoSide(piece.stage, piece.position);
}

export function legacyMediaPath(processId: string, pieceId: string): string {
  return `/api/v1/legacy-archive/processes/${processId}/media/${pieceId}/file`;
}

const STAGES: readonly string[] = ["ENTRY", "EXIT", "REPAIRS", "DOCUMENTS"];

export function adaptLegacyMedia(response: unknown): LegacyMedia {
  const data = response && typeof response === "object" && "data" in response ? (response as { data?: unknown }).data : response;
  const body = (data ?? {}) as { pieces?: unknown; media_counters?: unknown };
  if (!Array.isArray(body.pieces) || !Array.isArray(body.media_counters)) throw new Error("Resposta inesperada da vistoria antiga.");
  const pieces = body.pieces.flatMap((item): LegacyMediaPiece[] => {
    const row = (item ?? {}) as Record<string, unknown>;
    const { id, kind, stage, position, availability } = row;
    if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id) || typeof kind !== "string") return [];
    const serverLabel = typeof row.safe_message === "string" ? row.safe_message : null;
    return [{
      id,
      kind,
      stage: typeof stage === "string" && STAGES.includes(stage) ? stage as LegacyMediaStage : "NONE",
      position: typeof position === "string" ? position : "",
      available: availability === "disponivel",
      pendingLabel: serverLabel ?? (availability === "ausente" ? "Arquivo ausente" : "Arquivo indisponível"),
    }];
  });
  const counters = body.media_counters.flatMap((item): LegacyMediaCounter[] => {
    const row = (item ?? {}) as Record<string, unknown>;
    const { counter_column: column, declared, found } = row;
    if (typeof declared !== "number" || typeof found !== "number" || (declared === 0 && found === 0)) return [];
    return [{ label: (typeof column === "string" ? COUNTER_LABELS[column] : undefined) ?? "Outros arquivos", declared, found }];
  });
  return { pieces, counters };
}
