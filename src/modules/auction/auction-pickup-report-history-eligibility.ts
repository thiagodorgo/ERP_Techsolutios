import type { AuctionPickupReportFilters } from "./auction-pickup-report.types.js";

export type HistoricalPickupEligibilityInput = {
  readonly sourceTable: string;
  readonly batchStatus: string;
  readonly vehicleStatus: number | string | null;
  readonly releasedAt: Date | null;
  readonly periodBlocked: boolean;
  readonly issues: readonly {
    readonly state: string;
    readonly severity: string;
  }[];
};

export type HistoricalPickupEligibility = "include" | "pending_review" | "outside";

type PickupPeriod = Pick<AuctionPickupReportFilters, "releasedFrom" | "releasedToExclusive">;

/**
 * Classifica uma ficha já recortada. O leitor entrega somente issues da própria origem
 * e interpreta a data legada de saída antes da chamada.
 */
export function classifyHistoricalPickup(
  row: HistoricalPickupEligibilityInput,
  period: PickupPeriod = {},
): HistoricalPickupEligibility {
  if (row.sourceTable !== "veiculos" || row.batchStatus !== "done" || row.periodBlocked) {
    return "outside";
  }
  if (row.vehicleStatus !== 11 && row.vehicleStatus !== "11") return "outside";

  const releasedAt = row.releasedAt?.getTime() ?? Number.NaN;
  if (!Number.isFinite(releasedAt)) return "outside";
  if (period.releasedFrom && releasedAt < period.releasedFrom.getTime()) return "outside";
  if (period.releasedToExclusive && releasedAt >= period.releasedToExclusive.getTime()) return "outside";

  if (row.issues.some(({ state, severity }) => state === "open" && severity !== "info")) {
    return "pending_review";
  }
  return "include";
}
