import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// B-LEG-M06-09 (F1) — contratos do envio de lote ao leiloeiro.
// O ATOR mínimo é { tenantId, userId } (o resolveScope só precisa desses dois campos). A rota
// injeta o ator canônico (AuctionActorContext, que é superset) e os testes DB injetam o par nu.

import { AuctionError } from "./auction.types.js";

export const AUCTION_LIVE_PAYMENT_INTENT_STATUSES = ["pending", "cancel_requested", "funds_held", "disputed"] as const;

export type DispatchAuctioneer = {
  readonly id: string;
  readonly branchId: string | null;
  readonly email: string | null;
  readonly status: string;
};

export function auctioneerNotFound(): AuctionError {
  return new AuctionError(404, "AUCTIONEER_NOT_FOUND", "auctioneer_not_found", "Official auctioneer was not found.");
}

export function assertDispatchAuctioneerActive(status: string): void {
  if (status !== "ACTIVE") {
    throw new AuctionError(422, "AUCTIONEER_INACTIVE", "auctioneer_inactive", "O leiloeiro está inativo.");
  }
}

export function lotDispatchNotReady(): AuctionError {
  return new AuctionError(409, "LOT_DISPATCH_NOT_READY", "lot_dispatch_not_ready", "O pacote do lote ainda não está pronto para envio.");
}

export function assertLotDispatchSendStatus(status: string, resend: boolean): void {
  if (!resend && status !== "READY") throw lotDispatchNotReady();
  if (resend && !["SENT", "CONFIRMED", "FAILED"].includes(status)) {
    throw new AuctionError(409, "LOT_DISPATCH_NOT_SENT", "lot_dispatch_not_sent", "O lote só pode ser reenviado após o envio, a confirmação ou uma falha.");
  }
}

export function projectLotDispatchStatus(status: string, confirmationExpiresAt: Date | null, now: Date): string {
  if (status === "SENT" && confirmationExpiresAt !== null && now.getTime() >= confirmationExpiresAt.getTime()) {
    return "EXPIRED";
  }
  return status;
}

export type AuctionLotDispatchCreateInput = {
  readonly tenantId: string;
  readonly branchId: string | null; // snapshot da filial do evento
  readonly scope: EffectiveUserAccessScope;
  readonly eventId: string;
  readonly auctioneerId: string;
  readonly auctioneerSnapshot: Pick<DispatchAuctioneer, "branchId">;
  readonly recipientEmail: string;
  readonly actorId: string; // userId que preparou/envia o dispatch (created_by/updated_by)
};

export type AuctionLotDispatchCreateResult = {
  readonly id: string;
};

export type AuctionLotWithoutPhoto = {
  readonly lotNumber: string;
  readonly plate: string | null;
  readonly model: string | null;
};

export type AuctionLotDispatchListItem = {
  readonly id: string;
  readonly eventId: string;
  readonly auctioneerId: string;
  readonly recipientEmail: string;
  readonly status: string;
  readonly itemCount: number;
  readonly downloadedAt: Date | null;
  readonly lotsWithoutPhotos?: readonly string[] | null;
  readonly vehiclesWithoutPhotos?: readonly AuctionLotWithoutPhoto[] | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly prepareError?: string;
  readonly confirmedAt?: Date | null;
  readonly attempts?: readonly {
    readonly attemptNo: number;
    readonly status: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
    readonly createdAt: string;
  }[];
};

export type ScopedAuctionLotDispatchListItem = Omit<AuctionLotDispatchListItem, "confirmedAt" | "attempts" | "downloadedAt"> & {
  readonly branchId: string | null;
  readonly vehicleYardIds: readonly (string | null)[];
};

export type AuctionLotDispatchRecord = ScopedAuctionLotDispatchListItem & {
  readonly tenantId: string;
  readonly eventBranchId: string | null;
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
