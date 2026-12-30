import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
import { adaptReturnPage, type LaunchReturnInput, type ReturnPage, type ReturnSituation } from "./auction-return.adapter";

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

export function confirmReturn(context: AuctionApiContext, eventId: string, entryId: string): Promise<void> {
  return post(context, returnPath(eventId, `/entries/${encodeURIComponent(entryId)}/confirm`), {});
}

export function sendBackReturn(context: AuctionApiContext, eventId: string, entryId: string, reason: string): Promise<void> {
  return post(context, returnPath(eventId, `/entries/${encodeURIComponent(entryId)}/send-back`), { reason });
}
