import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { AuctionError } from "./auction.types.js";

export type AuctionWinnerVersion = {
  readonly id: string; readonly tenantId: string; readonly processId: string; readonly saleId: string;
  readonly partyId: string; readonly roleId: string; readonly previousId: string | null;
  readonly reason: string | null; readonly recordedBy: string; readonly recordedAt: Date;
};
export type RecordAuctionWinnerInput = {
  readonly tenantId: string; readonly processId: string; readonly partyId: string; readonly actorId: string;
  readonly reason: string | null; readonly occurredAt: Date; readonly scope: EffectiveUserAccessScope;
};
export type RecordAuctionWinnerResult = { readonly winner: AuctionWinnerVersion; readonly created: boolean };

export function assertWinnerCorrectionReason(_previous: AuctionWinnerVersion | undefined, input: RecordAuctionWinnerInput, _hasPreviousRole = false): void {
  if (!input.reason?.trim()) {
    throw new AuctionError(422, "AUCTION_INVALID", "winner_reason_required", "Informe o motivo da correção ou da confirmação do arrematante.");
  }
}

export function assertWinnerRecorderIsDifferent(winner: AuctionWinnerVersion | undefined, actorId: string): void {
  if (winner?.recordedBy === actorId) {
    throw new AuctionError(403, "AUCTION_PERMISSION_DENIED", "self_pickup_forbidden", "Outra pessoa deve autorizar ou registrar a retirada após a correção do arrematante.");
  }
}

export function assertWinnerMatchesAuthorization(winner: AuctionWinnerVersion | undefined, partyId: string): void {
  if (!winner) throw new AuctionError(409, "AUCTION_CONFLICT", "sale_winner_party_missing", "Confirme a pessoa do arrematante antes de autorizar ou registrar a retirada.");
  if (winner && winner.partyId !== partyId) {
    throw new AuctionError(409, "AUCTION_CONFLICT", "pickup_winner_mismatch", "O arrematante foi corrigido. Troque a autorização antes da retirada.");
  }
}
