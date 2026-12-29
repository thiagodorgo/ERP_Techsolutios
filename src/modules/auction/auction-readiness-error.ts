import { AuctionLotsNotEligibleError, type AuctionLotCreationFields, type AuctionLotRejection } from "./auction.types.js";

export function auctionReadinessLotError(items: readonly AuctionLotRejection[], single = false): AuctionLotsNotEligibleError {
  const reason = items[0]?.reasons[0];
  if (reason === "lot_already_closed_in_event" || reason === "already_lotted") {
    const code = reason === "already_lotted" ? "process_already_lotted" : reason;
    const id = items[0].process_id;
    const message = reason === "already_lotted"
      ? `Process ${id} already has an active lot.` : `Process ${id} has a withdrawn lot in this event.`;
    return new AuctionLotsNotEligibleError(items, 409, "AUCTION_CONFLICT", code, message);
  }
  if (single && items.length === 1) {
    const { process_id, reasons } = items[0];
    const message = reasons.length === 1 && reasons[0] === "debts_settled"
      ? `Process ${process_id} debts are already settled.`
      : `Process ${process_id} is not eligible: ${reasons.join(", ")}.`;
    return new AuctionLotsNotEligibleError(items, 422, "AUCTION_INVALID", "process_not_eligible", message);
  }
  return new AuctionLotsNotEligibleError(items);
}

export function requireNewAuctionLotClassification(processIds: readonly string[], fields?: AuctionLotCreationFields) {
  if (processIds.length > 0 && !fields?.classification) {
    throw auctionReadinessLotError(
      processIds.map((process_id) => ({ process_id, reasons: ["classification_required"] })),
      fields !== undefined && fields.mode !== "batch",
    );
  }
}

const markReasonAliases: Readonly<Record<string, string>> = {
  notification_incomplete: "auction_notification_trail_incomplete",
  deadline_not_reached: "auction_deadline_not_reached",
  chain_broken: "auction_chain_broken",
  release_in_progress: "auction_release_in_progress",
  debts_settled: "auction_debts_settled",
};

export function markAuctionReadinessError(
  processId: string,
  reasons: readonly string[],
  fromEntryEnabled: boolean,
): AuctionLotsNotEligibleError {
  // O código primário do dossiê mantém os consumidores antigos. Os itens carregam a ordem da régua.
  const legacyPrecedence = [
    "auction_scope_not_public",
    ...(fromEntryEnabled ? ["owner_notice_missing"] : []),
    "notification_incomplete",
    "auction_owner_initial_missing",
  ];
  const primary = legacyPrecedence.find((reason) => reasons.includes(reason)) ?? reasons[0];
  const reason = markReasonAliases[primary] ?? primary;
  const code = (primary in markReasonAliases && primary !== "debts_settled")
    || ["auction_scope_not_public", "owner_notice_missing", "auction_owner_initial_missing"].includes(primary)
    ? "IMPOUND_GUARD_FAILED" : "AUCTION_GUARD_FAILED";
  return new AuctionLotsNotEligibleError([{ process_id: processId, reasons }], 409, code,
    reason, "The process does not meet auction eligibility requirements.");
}
