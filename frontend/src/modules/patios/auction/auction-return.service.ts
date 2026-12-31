import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
import { adaptResultCorrections, adaptReturnPage, type LaunchReturnInput, type ResultCorrections, type ReturnPage, type ReturnSituation } from "./auction-return.adapter";

// B-LEG-M06-07 — cliente do retorno do leilão. A leitura deixa o erro subir (o hook classifica); as ações carregam o
// motivo do servidor, e a situação nova vem sempre da releitura da lista.

export const RETURN_PAGE_SIZE = 25;

export class ReturnActionError extends Error {
  constructor(readonly status: number | null, readonly reason: string | null) {
    super(reason ?? "return_action_failed");
    this.name = "ReturnActionError";
  }
}

const returnPath = (eventId: string, suffix = ""): string => `/auction-events/${encodeURIComponent(eventId)}/return${suffix}`;

async function post(context: AuctionApiContext, path: string, body: Record<string, unknown>): Promise<void> {
  try {
    await apiRequest<unknown>(path, { ...context, method: "POST", body });
  } catch (error) {
    throw error instanceof ApiError ? new ReturnActionError(error.status, error.reason ?? null) : new ReturnActionError(null, null);
  }
}

export async function getAuctionReturn(context: AuctionApiContext, eventId: string, situation: ReturnSituation | null, page: number): Promise<ReturnPage> {
  // Modo demonstração: vazio honesto.
  if (isMockMode()) {
    return {
      event: { name: "Leilão", auctionOn: null, cancelled: false }, items: [], total: 0, page: 1, limit: RETURN_PAGE_SIZE,
      counts: { awaiting: 0, to_review: 0, sold: 0, out: 0 }, held: false, canLaunch: false, canReview: false,
    };
  }
  const query = new URLSearchParams({ page: String(page), limit: String(RETURN_PAGE_SIZE), ...(situation ? { situation } : {}) });
  return adaptReturnPage(await apiRequest<unknown>(returnPath(eventId, `?${query}`), context));
}

export function launchReturn(context: AuctionApiContext, eventId: string, input: LaunchReturnInput): Promise<void> {
  return post(context, returnPath(eventId, "/entries"), { ...input });
}

export function confirmReturn(context: AuctionApiContext, eventId: string, entryId: string, soleReason?: string): Promise<void> {
  return post(context, returnPath(eventId, `/entries/${encodeURIComponent(entryId)}/confirm`), soleReason ? { sole_reason: soleReason } : {});
}

export function sendBackReturn(context: AuctionApiContext, eventId: string, entryId: string, reason: string): Promise<void> {
  return post(context, returnPath(eventId, `/entries/${encodeURIComponent(entryId)}/send-back`), { reason });
}

// Correção de um resultado já gravado: uma pessoa pede, outra decide.
export type ResultCorrectionInput = { readonly process_id: string; readonly outcome: "SOLD" | "DESERTED"; readonly sold_amount?: string };
const correctionsPath = (eventId: string, suffix = ""): string => `/auction-events/${encodeURIComponent(eventId)}/result-differences${suffix}`;

export async function getResultCorrections(context: AuctionApiContext, eventId: string): Promise<ResultCorrections> {
  if (isMockMode()) return { items: [], canCorrect: false };
  return adaptResultCorrections(await apiRequest<unknown>(correctionsPath(eventId), context));
}

export function requestResultCorrection(context: AuctionApiContext, eventId: string, input: ResultCorrectionInput): Promise<void> {
  return post(context, correctionsPath(eventId), { ...input });
}

export function decideResultCorrection(context: AuctionApiContext, eventId: string, id: string, decision: "confirm" | "reject", reason: string): Promise<void> {
  return post(context, correctionsPath(eventId, "/decide"), { difference_ids: [id], decision, reason });
}

// Envio por fora do sistema: a marca do lote. Nada é enviado ao leiloeiro.
export type SentOutside = { readonly sentOn: string | null; readonly reason: string | null; readonly markedByName: string | null; readonly canMark: boolean };

const sentOutsidePath = (eventId: string, lotId: string): string =>
  `/auction-events/${encodeURIComponent(eventId)}/lots/${encodeURIComponent(lotId)}/sent-outside`;

export async function getSentOutside(context: AuctionApiContext, eventId: string, lotId: string): Promise<SentOutside | null> {
  if (isMockMode()) return null;
  const raw = (await apiRequest<unknown>(sentOutsidePath(eventId, lotId), context)) as Record<string, unknown> | null;
  if (!raw || typeof raw.can_mark !== "boolean") return null;
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
  return { sentOn: text(raw.sent_on), reason: text(raw.reason), markedByName: text(raw.marked_by_name), canMark: raw.can_mark };
}

export function markSentOutside(context: AuctionApiContext, eventId: string, lotId: string, sentOn: string, reason: string): Promise<void> {
  return post(context, sentOutsidePath(eventId, lotId), { sent_on: sentOn, reason });
}
