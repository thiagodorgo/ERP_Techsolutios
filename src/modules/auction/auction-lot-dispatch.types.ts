// B-LEG-M06-09 (F1) — contratos do envio de lote ao leiloeiro.
// O ATOR mínimo é { tenantId, userId } (o resolveScope só precisa desses dois campos). A rota
// injeta o ator canônico (AuctionActorContext, que é superset) e os testes DB injetam o par nu.

import { AuctionError } from "./auction.types.js";

export type DispatchAuctioneer = {
  readonly id: string;
  readonly branchId: string | null;
  readonly email: string | null;
  readonly status: string;
};

export function auctioneerNotFound(): AuctionError {
  return new AuctionError(404, "AUCTIONEER_NOT_FOUND", "auctioneer_not_found", "Official auctioneer was not found.");
}

export type AuctionLotDispatchCreateInput = {
  readonly tenantId: string;
  readonly branchId: string | null; // snapshot congelado do pátio do evento (pode ser null)
  readonly eventId: string;
  readonly auctioneerId: string;
  readonly auctioneerSnapshot: Pick<DispatchAuctioneer, "branchId" | "status">;
  readonly recipientEmail: string; // email congelado do leiloeiro no momento da criação
  readonly actorId: string; // userId que preparou/envia o dispatch (created_by/updated_by)
};

export type AuctionLotDispatchCreateResult = {
  readonly id: string;
};

export type AuctionLotDispatchListItem = {
  readonly id: string;
  readonly eventId: string;
  readonly auctioneerId: string;
  readonly recipientEmail: string;
  readonly status: string;
  readonly itemCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type AuctionLotDispatchRecord = AuctionLotDispatchListItem & {
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly branchName?: string | null;
  readonly eventName?: string;
  readonly recipientEmail: string;
  readonly artifactRef: string | null;
  readonly version: number;
};

export type AuctionLotSendAttemptInput = {
  readonly tenantId: string;
  readonly dispatchId: string;
  readonly actorId: string;
  readonly senderEmail: string;
  readonly ccEmails: readonly string[];
  readonly subject: string;
  readonly downloadToken: { readonly id: string; readonly hash: string; readonly expiresAt: Date };
  readonly confirmToken: { readonly id: string; readonly hash: string; readonly expiresAt: Date };
  readonly resend: boolean;
};

export type AuctionLotSendAttemptResult = { readonly attemptId: string; readonly attemptNo: number };
