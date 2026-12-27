import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { AuctionError } from "./auction.types.js";

export function canAccessLotVehicles(scope: EffectiveUserAccessScope, yardIds: readonly (string | null)[]): boolean {
  return yardIds.every((yardId) => canAccessRequiredYard(scope, yardId));
}

export function lotDispatchNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_LOT_DISPATCH_NOT_FOUND", "lot_dispatch_not_found", "Lot dispatch was not found.");
}
