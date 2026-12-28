import type {
  MonthlyCustodyCoverage,
  MonthlyCustodyEvent,
  MonthlyCustodyFact,
  MonthlyCustodyInput,
  MonthlyCustodyPosition,
  MonthlyCustodyScope,
  MonthlyCustodyWindow,
} from "./monthly-authority.custody.types.js";

function byEventOrder(left: MonthlyCustodyEvent, right: MonthlyCustodyEvent): number {
  return left.at.getTime() - right.at.getTime() || left.seq - right.seq;
}

function custodyYards(input: MonthlyCustodyInput) {
  const transfers = input.transfers
    .filter((row) => row.status === "RECEIVED")
    .sort((left, right) => left.closedAt.getTime() - right.closedAt.getTime() || left.id.localeCompare(right.id));

  return {
    entry: transfers[0]?.fromYardId ?? input.yardId,
    at(cutoff: Date, boundary: "exclusive" | "inclusive"): string {
      const yardMoves = transfers.filter((row) =>
        boundary === "inclusive" ? row.closedAt <= cutoff : row.closedAt < cutoff);
      return yardMoves.at(-1)?.toYardId ?? transfers[0]?.fromYardId ?? input.yardId;
    },
  };
}

function lastExitAt(
  input: MonthlyCustodyInput,
  eventsBeforeCutoff: readonly MonthlyCustodyEvent[],
  cutoff: Date,
): Date | null {
  const reopenings = input.events.filter((event) => {
    const isReopening = event.type === "STATUS_CHANGE" && event.from === "RELEASED" && event.to === "ACTIVE_CUSTODY";
    return isReopening && event.reason === "settlement_reversal";
  });
  const releases = eventsBeforeCutoff.filter((release) => {
    if (release.type !== "RELEASE") return false;
    const undone = reopenings.some((row) => row.seq > release.seq && row.at < cutoff);
    return !undone;
  });
  const recycling = eventsBeforeCutoff.filter((event) =>
    event.type === "STATUS_CHANGE" && event.to === "DIRECT_RECYCLING"
    && (event.reason === "two_strikes_scrap" || event.reason === "unrecoverable_direct"));
  const physicalExits = input.exits.filter((exit) => {
    const leftBeforeCutoff = exit.at < cutoff;
    return leftBeforeCutoff;
  });
  const exits = [...releases, ...recycling, ...physicalExits];
  return exits.reduce<Date | null>((last, exit) => last === null || exit.at > last ? exit.at : last, null);
}

/**
 * Projects one process as of the end of the civil month. Each fact is scoped
 * using its own yard before the caller counts it or displays its date.
 */
export function resolveMonthlyCustody(
  input: MonthlyCustodyInput,
  window: MonthlyCustodyWindow,
  scope: MonthlyCustodyScope,
): MonthlyCustodyPosition {
  const cutoff = window.toExclusive;
  if (input.enteredAt === null || input.enteredAt >= cutoff) {
    return { entry: null, exit: null, inYardId: null, recolhido: false, liberado: false, coverage: [] };
  }

  const coverage = new Set<MonthlyCustodyCoverage>();
  const isVisible = (yardId: string) => scope.allowedYardIds.includes(yardId)
    && (scope.yardId === undefined || scope.yardId === yardId);
  const visibleFact = (at: Date, yardId: string): MonthlyCustodyFact | null => {
    if (isVisible(yardId)) return { at, yardId };
    coverage.add("yard_fact_out_of_scope");
    return null;
  };

  const yards = custodyYards(input);
  const voided = input.voidedAt !== undefined && input.voidedAt < cutoff;
  const entry = voided ? null : visibleFact(input.enteredAt, yards.entry);

  const eventsBeforeCutoff = input.events.filter((event) => event.at < cutoff);
  const exitAt = lastExitAt(input, eventsBeforeCutoff, cutoff);
  const exit = exitAt === null ? null : visibleFact(exitAt, yards.at(exitAt, "inclusive"));
  const lastRepairMove = eventsBeforeCutoff
    .filter((event) => event.type === "STATUS_CHANGE")
    .filter((event) => event.to === "RELEASED_FOR_REPAIR" || event.from === "RELEASED_FOR_REPAIR")
    .sort(byEventOrder).at(-1);
  const inRepair = lastRepairMove !== undefined && lastRepairMove.to === "RELEASED_FOR_REPAIR";
  const legacyRecyclingAt = input.legacyRecyclingAt;
  const legacyRecyclingUnverified = exitAt === null
    && legacyRecyclingAt !== undefined && legacyRecyclingAt < cutoff;

  let inYardId: string | null = null;
  if (!voided && exitAt === null && !inRepair && !legacyRecyclingUnverified) {
    const yardId = yards.at(cutoff, "exclusive");
    if (isVisible(yardId)) inYardId = yardId;
    else coverage.add("yard_fact_out_of_scope");
  }
  if (legacyRecyclingUnverified && isVisible(yards.at(legacyRecyclingAt, "exclusive"))) {
    coverage.add("legacy_recycling_exit_unverified");
  }
  if ((entry !== null || exit !== null || inYardId !== null)
      && eventsBeforeCutoff.some((event) => event.type === "YARD_TRANSFER" && event.phase === undefined)) {
    coverage.add("legacy_yard_transfer");
  }
  return {
    entry,
    exit,
    inYardId,
    recolhido: entry !== null && entry.at >= window.from,
    liberado: exit !== null && exit.at >= window.from,
    coverage: [...coverage],
  };
}
