import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { AuctionError } from "./auction.types.js";

// B-LEG-M06-07 — retorno do leilão. A tela mostra os lotes ENVIADOS ao leiloeiro; uma pessoa lança o valor da venda e
// OUTRA confere antes de virar venda. Tudo aqui é decisão pura, usada igual pelo banco e pela memória.

export const RETURN_SITUATIONS = ["awaiting", "to_review", "sold", "out"] as const;
export type ReturnSituation = (typeof RETURN_SITUATIONS)[number];
export type ReturnEntryStatus = "PENDING" | "RETURNED" | "CONFIRMED";
export type ReturnWinner = { readonly name: string; readonly documentType: string; readonly documentNumber: string };

export type ReturnEntry = {
  readonly id: string;
  readonly eventId: string;
  readonly itemId: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly clientActionId: string;
  readonly saleAmount: string;
  readonly winner?: ReturnWinner;
  readonly status: ReturnEntryStatus;
  readonly createdBy: string;
  readonly createdByName?: string | null;
  readonly createdAt: Date;
  readonly reviewedBy?: string | null;
  readonly reviewedByName?: string | null;
  readonly reviewedAt?: Date | null;
  readonly reviewReason?: string | null;
};

export type ReturnItem = {
  readonly itemId: string;
  readonly lotId: string;
  readonly processId: string;
  readonly yardId: string | null;
  readonly lotNumber: string | null;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly situation: ReturnSituation;
  readonly roundNumber: number | null;
  readonly soldAmount: string | null;
  readonly entry?: ReturnEntry;
  /** Lote entregue ao leiloeiro fora do sistema: não há item de envio, e o identificador é o do próprio lote. */
  readonly outside?: boolean;
};

export type ReturnEvent = {
  readonly id: string;
  readonly branchId: string | null;
  readonly name: string;
  readonly auctionOn: string;
  readonly status: string;
};

export type LaunchReturnInput = {
  readonly tenantId: string;
  readonly eventId: string;
  readonly itemId: string;
  readonly clientActionId: string;
  readonly saleAmount: string;
  readonly winner?: ReturnWinner;
  readonly actorId: string;
  readonly scope: EffectiveUserAccessScope;
};

export type ReviewReturnInput = {
  readonly tenantId: string; readonly entryId: string; readonly actorId: string; readonly occurredAt: Date;
  /** Só quando quem lançou confere sozinho. */
  readonly soleReason?: string;
};

export type ReturnReviewerCandidate = {
  readonly userId: string; readonly active: boolean; readonly permissions: readonly string[]; readonly scope: EffectiveUserAccessScope;
};

/** D-DONO-3012-RETORNO-PESSOA-UNICA — outra pessoa habilitada no pátio: ativa, com a permissão e com alcance. */
export function isOtherReturnReviewer(person: ReturnReviewerCandidate, actorId: string, yardId: string | null): boolean {
  return person.userId !== actorId && person.active
    && person.permissions.includes("auction:record_return") && person.permissions.includes("impound:transition")
    && canAccessRequiredYard(person.scope, yardId);
}

export type LotSendState = {
  readonly lotId: string; readonly processId: string; readonly yardId: string | null; readonly withdrawn: boolean; readonly sentBySystem: boolean;
  readonly outside?: { readonly sentOn: string; readonly reason: string; readonly markedByName: string | null };
};

export type SentOutsideInput = {
  readonly tenantId: string; readonly eventId: string; readonly eventBranchId: string | null; readonly lotId: string;
  readonly sentOn: string; readonly reason: string; readonly actorId: string; readonly occurredAt: Date;
};

/** Situação do lote enviado. Só o lote que ainda espera resultado recebe lançamento. */
export function returnSituation(row: {
  readonly withdrawn: boolean; readonly lotted: boolean; readonly roundNumber: number | null;
  readonly roundOutcome: string | null; readonly defaulted: boolean; readonly hasPending: boolean;
}): ReturnSituation {
  if (row.roundOutcome === "SOLD" && !row.defaulted) return "sold";
  if (row.withdrawn || !row.lotted || row.roundNumber === null || row.roundOutcome !== null) return "out";
  return row.hasPending ? "to_review" : "awaiting";
}

export function returnItemNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_RETURN_NOT_FOUND", "return_item_not_found", "O lote não foi encontrado neste leilão.");
}

export function returnEntryNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_RETURN_NOT_FOUND", "return_entry_not_found", "O lançamento não foi encontrado neste leilão.");
}

export function returnEntryDecided(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", "return_entry_already_decided", "Este lançamento já foi decidido. Atualize a lista.");
}

export function returnEntryPending(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", "return_entry_pending", "Este lote já tem um valor lançado, à espera da conferência.");
}

/** Conferido de novo sob a trava do processo: outra pessoa pode ter lançado, vendido ou retirado o lote. */
export function assertCanLaunch(item: ReturnItem | undefined, scope: EffectiveUserAccessScope): asserts item is ReturnItem & { roundNumber: number } {
  if (!item || !canAccessRequiredYard(scope, item.yardId)) throw returnItemNotFound();
  if (item.situation === "to_review") throw returnEntryPending();
  if (item.situation === "sold") throw new AuctionError(409, "AUCTION_CONFLICT", "return_item_sold", "Este lote já tem uma venda registrada.");
  if (item.situation !== "awaiting") throw new AuctionError(409, "AUCTION_CONFLICT", "return_item_unavailable", "Este lote não está à espera do resultado do leilão.");
}

/** A mesma chave só repete o MESMO lançamento, da mesma pessoa. */
export function assertSameLaunch(saved: ReturnEntry, input: LaunchReturnInput): void {
  const same = saved.eventId === input.eventId && saved.itemId === input.itemId && saved.saleAmount === input.saleAmount
    && saved.createdBy === input.actorId && saved.winner?.name === input.winner?.name
    && saved.winner?.documentType === input.winner?.documentType && saved.winner?.documentNumber === input.winner?.documentNumber;
  if (!same) {
    throw new AuctionError(409, "AUCTION_CONFLICT", "idempotency_conflict", "Este pedido já foi usado com outros dados. Confira a lista e lance de novo.");
  }
}

const PARTICLES = new Set(["da", "das", "de", "di", "do", "dos", "e"]);

/** O primeiro nome aparece; o resto do nome fica escondido (decisão do dono de 23/12). */
export function maskReturnName(name: string): string {
  const [first = "", ...rest] = name.trim().split(/\s+/);
  return [first, ...rest.map((word) => (PARTICLES.has(word.toLowerCase()) ? word : `${word[0]!.toUpperCase()}***`))].join(" ");
}

/** CPF com o grupo do meio escondido (529.***.247-25). Os demais documentos seguem a mesma ideia. */
export function maskReturnDocument(documentType: string, documentNumber: string): string {
  const digits = documentNumber.replace(/\D/g, "");
  if (documentType === "CPF" && digits.length === 11) return `${digits.slice(0, 3)}.***.${digits.slice(6, 9)}-${digits.slice(9)}`;
  if (documentType === "CNPJ" && digits.length === 14) return `${digits.slice(0, 2)}.***.***/${digits.slice(8, 12)}-${digits.slice(12)}`;
  return `***${documentNumber.length > 5 ? documentNumber.slice(-3) : ""}`;
}

export function selfReviewForbidden(): AuctionError {
  return new AuctionError(403, "FORBIDDEN", "self_review_forbidden", "Quem lançou o valor não pode conferir. Peça a outra pessoa.");
}

export function lotNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_RETURN_NOT_FOUND", "lot_not_found", "O lote não foi encontrado neste leilão.");
}

/** Repetir a MESMA marca devolve a já gravada; qualquer diferença é recusada. */
export function assertSentOutsideAllowed(lot: LotSendState, input: SentOutsideInput): { readonly repeated: boolean } {
  if (lot.outside) {
    if (lot.outside.sentOn === input.sentOn && lot.outside.reason === input.reason) return { repeated: true };
    throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_marked_sent", "Este lote já está marcado como enviado por fora, com outra data ou outro motivo.");
  }
  if (lot.sentBySystem) throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_sent", "Este lote já foi enviado ao leiloeiro pelo sistema.");
  if (lot.withdrawn) throw new AuctionError(409, "AUCTION_CONFLICT", "lot_withdrawn", "Este lote foi retirado do leilão.");
  return { repeated: false };
}
