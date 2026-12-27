import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
import { adaptAuctioneerOptions, adaptLotDispatchList } from "./lot-dispatch.adapter";
import type { AuctioneerOption, LotDispatch } from "./lot-dispatch.types";

// B-LEG-M06-LOTE-ENVIO (F6) — cliente do envio do lote ao leiloeiro. Toda chamada passa pelo cliente HTTP comum. As
// leituras deixam o erro subir (o hook classifica); as ações carregam o motivo do servidor. Nenhuma ação devolve
// "enviado": o servidor responde só que recebeu o pedido, e a situação vem da releitura da lista.

export class LotDispatchActionError extends Error {
  constructor(
    readonly status: number | null,
    readonly reason: string | null,
  ) {
    super(reason ?? "lot_dispatch_action_failed");
    this.name = "LotDispatchActionError";
  }
}

const dispatchesPath = (eventId: string, suffix = ""): string => `/auction-events/${encodeURIComponent(eventId)}/lot-dispatches${suffix}`;

async function post(context: AuctionApiContext, path: string, body: Record<string, unknown>): Promise<void> {
  try {
    await apiRequest<unknown>(path, { ...context, method: "POST", body });
  } catch (error) {
    throw error instanceof ApiError ? new LotDispatchActionError(error.status, error.reason ?? null) : new LotDispatchActionError(null, null);
  }
}

// GET (screen:patios.auctions + impound:read). Modo demonstração → vazio honesto.
export async function listLotDispatches(context: AuctionApiContext, eventId: string): Promise<readonly LotDispatch[]> {
  if (isMockMode()) return [];
  return adaptLotDispatchList(await apiRequest<unknown>(dispatchesPath(eventId), context));
}

// GET /letter-cadastros/auctioneers (impound:read), já recortado pelo servidor ao alcance da pessoa.
export async function listAuctioneers(context: AuctionApiContext): Promise<readonly AuctioneerOption[]> {
  if (isMockMode()) return [];
  return adaptAuctioneerOptions(await apiRequest<unknown>("/letter-cadastros/auctioneers", context));
}

// As três ações exigem screen:patios.auctions + auction:send_lot no servidor.
export function createLotDispatch(context: AuctionApiContext, eventId: string, auctioneerId: string): Promise<void> {
  return post(context, dispatchesPath(eventId), { auctioneer_id: auctioneerId });
}

export function sendLotDispatch(context: AuctionApiContext, eventId: string, dispatchId: string): Promise<void> {
  return post(context, dispatchesPath(eventId, `/${encodeURIComponent(dispatchId)}/send`), {});
}

export function resendLotDispatch(context: AuctionApiContext, eventId: string, dispatchId: string): Promise<void> {
  return post(context, dispatchesPath(eventId, `/${encodeURIComponent(dispatchId)}/resend`), {});
}
