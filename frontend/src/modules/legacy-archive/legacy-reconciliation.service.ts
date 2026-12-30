import { apiData } from "../../services/api/client";
import type { LegacyArchiveApiContext } from "./legacy-archive.types";

export const LEGACY_RECONCILIATION_PERMISSIONS = ["legacy_import:read", "legacy_import:read_reconciliation"] as const;

export type LegacyReconciliationReport = {
  readonly status: "ready" | "blocked";
  readonly generatedAt: string;
  readonly retentions?: readonly { readonly reason: string; readonly count: number }[];
  readonly dimensions: {
    readonly parity?: { readonly data: {
      readonly fields: readonly Comparison[];
      readonly entries: readonly Comparison[];
    } };
    readonly money?: { readonly data: {
      readonly sourceEffects: number;
      readonly differences: number;
      readonly totals: readonly MoneyComparison[];
    } };
  };
};

type Comparison = { readonly missingEvidence: boolean; readonly differences: number };
export type MoneyComparison = {
  readonly group: string;
  readonly sourceCount?: number;
  readonly targetCount?: number;
  readonly sourceCents: string;
  readonly targetCents: string;
  readonly differenceCents: string;
};

export function reconciliationPath(batchId: string): string {
  return `/legacy-import/batches/${encodeURIComponent(batchId)}/reconciliation`;
}

export async function readLegacyReconciliation(context: LegacyArchiveApiContext, batchId: string, signal: AbortSignal) {
  const report = await apiData<LegacyReconciliationReport & { readonly version: string }>(
    `${reconciliationPath(batchId)}?version=m04_reconciliation%401`,
    { ...context, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
  );
  if (report?.version !== "m04_reconciliation@1" ||
    (report.status !== "ready" && report.status !== "blocked") || !report.dimensions ||
    !Number.isFinite(Date.parse(report.generatedAt))) throw new Error("invalid_reconciliation_report");
  const { parity, money } = report.dimensions;
  if ((report.retentions !== undefined && !Array.isArray(report.retentions)) ||
    (parity && (!Array.isArray(parity.data?.fields) || !Array.isArray(parity.data?.entries))) ||
    (money && !Array.isArray(money.data?.totals))) throw new Error("invalid_reconciliation_dimensions");
  return report;
}
