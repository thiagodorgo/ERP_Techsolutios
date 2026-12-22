import type { InspectionPhotoItem, InspectionPhotoStage } from "./processes.types";

/** O mínimo de uma linha do painel que a seleção em lote precisa. */
export type SelectionRow = {
  readonly position: { readonly code: string; readonly label: string };
  readonly required: boolean;
  readonly photos: readonly InspectionPhotoItem[];
};

/** Uma foto a invalidar, com a posição de onde veio (para dizer ONDE falhou). */
export type PhotoToInvalidate = {
  readonly photoId: string;
  readonly position: string;
  readonly positionLabel: string;
};

export type BatchFailure = {
  readonly photoId: string;
  readonly position: string;
  readonly positionLabel: string;
  readonly message: string;
};

export type BatchSummary = {
  /** Fotos invalidadas agora. */
  readonly invalidated: number;
  /** Fotos que outra pessoa já tinha invalidado (404 `photo_not_found`). */
  readonly alreadyInvalid: number;
  /** Fotos que o servidor RECUSOU (houve resposta de erro), com a posição e o motivo. */
  readonly failed: readonly BatchFailure[];
  /**
   * Fotos cujo resultado é DESCONHECIDO: a conexão caiu ou o tempo esgotou, e o servidor pode ter gravado antes.
   * Não é falha: só a releitura da vistoria diz o que aconteceu.
   */
  readonly unknown: readonly PhotoToInvalidate[];
};

const STORED = "stored";
const isValidPhoto = (photo: InspectionPhotoItem) => photo.status === STORED;

/** Posições que podem ser marcadas: as que têm ao menos uma foto válida. */
export function selectablePositions(rows: readonly SelectionRow[]): string[] {
  return rows.filter((row) => row.photos.some(isValidPhoto)).map((row) => row.position.code);
}

/**
 * As fotos a invalidar: só as VÁLIDAS das posições marcadas, na ordem das posições. Foto de posição não marcada
 * e foto já invalidada nunca entram. Nada é apagado; a rota por id só invalida.
 */
export function photosToInvalidate(rows: readonly SelectionRow[], selected: ReadonlySet<string>): PhotoToInvalidate[] {
  const items: PhotoToInvalidate[] = [];
  for (const row of rows) {
    if (!selected.has(row.position.code)) continue;
    for (const photo of row.photos.filter((photo) => photo.status === "stored")) {
      items.push({ photoId: photo.id, position: row.position.code, positionLabel: row.position.label });
    }
  }
  return items;
}

/**
 * Os rótulos das posições obrigatórias da ENTRADA que ficariam sem foto válida. Como o lote invalida TODAS as fotos
 * válidas de cada posição marcada, toda obrigatória marcada fica vazia. Fora da entrada nada é obrigatório.
 */
export function requiredLeftEmpty(rows: readonly SelectionRow[], selected: ReadonlySet<string>, stage: InspectionPhotoStage): string[] {
  if (stage !== "ENTRY") return [];
  return rows
    .filter((row) => row.required && selected.has(row.position.code) && row.photos.some(isValidPhoto))
    .map((row) => row.position.label);
}

type ErrorLike = { readonly status?: unknown; readonly reason?: unknown; readonly message?: unknown };

function isAlreadyInvalid(error: unknown): boolean {
  const candidate = error as ErrorLike | null;
  return candidate?.status === 404 && candidate.reason === "photo_not_found";
}

/** Só resposta HTTP do servidor (com código numérico) é falha de verdade; sem ela, não se sabe se gravou. */
function hasServerAnswer(error: unknown): boolean {
  const status = (error as ErrorLike | null)?.status;
  // 502/503/504: quem respondeu foi o intermediário (proxy), não o servidor — a gravação pode ter acontecido.
  return typeof status === "number" && Number.isFinite(status) && status !== 502 && status !== 503 && status !== 504;
}

function messageOf(error: unknown): string {
  const message = (error as ErrorLike | null)?.message;
  return typeof message === "string" && message.trim() ? message : "Não foi possível invalidar a foto.";
}

/**
 * Invalida uma foto por vez, EM SEQUÊNCIA (cada invalidação entra na cadeia da custódia: a ordem do histórico é a ordem
 * da tela). Falha no meio não interrompe o resto e nunca parece sucesso: o resumo diz quantas foram, quantas já estavam
 * invalidadas e quais ficaram, com a posição e o motivo.
 */
export async function invalidateInSequence(
  items: readonly PhotoToInvalidate[],
  call: (photoId: string) => Promise<unknown>,
): Promise<BatchSummary> {
  let invalidated = 0;
  let alreadyInvalid = 0;
  const failed: BatchFailure[] = [];
  const unknown: PhotoToInvalidate[] = [];
  for (const item of items) {
    try {
      await call(item.photoId);
      invalidated += 1;
    } catch (error) {
      if (isAlreadyInvalid(error)) alreadyInvalid += 1;
      else if (!hasServerAnswer(error)) unknown.push(item);
      else failed.push({ ...item, message: messageOf(error) });
    }
  }
  return { invalidated, alreadyInvalid, failed, unknown };
}

/** As posições (sem repetir, na ordem) que ainda têm foto não invalidada depois do lote: elas continuam marcadas. */
export function positionsStillSelected(summary: BatchSummary): string[] {
  return [...new Set([...summary.failed, ...summary.unknown].map((item) => item.position))];
}

/**
 * Depois da releitura: foto desconhecida que a vistoria mostra invalidada passa a "invalidada"; a que continua válida passa
 * a "não invalidada" (agora confirmado). `null` = a releitura também falhou: nada muda, continua sem confirmação.
 */
export function resolveUnknown(summary: BatchSummary, invalidatedIds: ReadonlySet<string> | null): BatchSummary {
  if (invalidatedIds === null || summary.unknown.length === 0) return summary;
  const nowInvalid = summary.unknown.filter((item) => invalidatedIds.has(item.photoId));
  const stillValid = summary.unknown.filter((item) => !invalidatedIds.has(item.photoId));
  return {
    invalidated: summary.invalidated + nowInvalid.length,
    alreadyInvalid: summary.alreadyInvalid,
    failed: [...summary.failed, ...stillValid.map((item) => ({ ...item, message: "A conexão caiu e a foto continua válida." }))],
    unknown: [],
  };
}

/** A frase de resultado, sem termo técnico. */
export function describeBatch(summary: BatchSummary): { readonly title: string; readonly detail: string; readonly tone: "info" | "warning" | "danger" } {
  const parts: string[] = [];
  if (summary.invalidated > 0 || summary.failed.length === 0) parts.push(`${summary.invalidated} ${summary.invalidated === 1 ? "invalidada" : "invalidadas"}`);
  if (summary.alreadyInvalid > 0) parts.push(`${summary.alreadyInvalid} ${summary.alreadyInvalid === 1 ? "já estava invalidada" : "já estavam invalidadas"}`);
  if (summary.unknown.length > 0) {
    const labels = [...new Set(summary.unknown.map((item) => item.positionLabel))];
    const failedText = summary.failed.length > 0 ? ` ${summary.failed.length} ${summary.failed.length === 1 ? "foto foi recusada" : "fotos foram recusadas"} pelo sistema.` : "";
    return {
      title: `${parts.length > 0 ? `${parts.join(" · ")} · ` : ""}${summary.unknown.length} sem confirmação`,
      detail: `A conexão caiu e não deu para confirmar ${summary.unknown.length === 1 ? "a foto de" : "as fotos de"} ${joinPt(labels)}. Elas podem ter sido invalidadas ou não. Use "Conferir de novo".${failedText}`,
      tone: "warning",
    };
  }
  if (summary.failed.length === 0) return { title: parts.join(" · "), detail: "Todas as fotos marcadas foram tratadas. Nada foi apagado: o histórico guarda quem fez, quando e o motivo.", tone: "info" };
  const ok = summary.invalidated + summary.alreadyInvalid;
  const grouped = new Map<string, Map<string, number>>();
  for (const item of summary.failed) {
    const labels = grouped.get(item.message) ?? new Map<string, number>();
    labels.set(item.positionLabel, (labels.get(item.positionLabel) ?? 0) + 1);
    grouped.set(item.message, labels);
  }
  const failures = [...grouped]
    .map(([message, labels]) => `${joinPt([...labels].map(([label, count]) => (count > 1 ? `${label} (${count} fotos)` : label)))}: ${message}`)
    .join(" ");
  return {
    title: `${parts.join(" · ")}${parts.length > 0 ? " · " : ""}${summary.failed.length} não ${summary.failed.length === 1 ? "invalidada" : "invalidadas"}`,
    detail: `${ok > 0 ? `${ok} de ${ok + summary.failed.length} foram tratadas. ` : ""}Não foram invalidadas — ${failures} Só essas continuam marcadas para tentar de novo.`,
    tone: "danger",
  };
}

function joinPt(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}
