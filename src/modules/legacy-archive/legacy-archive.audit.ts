import { createHash } from "node:crypto";

import type { LegacyArchiveFilters } from "./legacy-archive.validators.js";

export function legacyArchiveSelectionHash(filters: LegacyArchiveFilters, recordIds: readonly string[]): string {
  const normalized = {
    screen: filters.screen,
    source_table: filters.sourceTable,
    record_class: filters.recordClass ?? null,
    period_state: filters.periodState ?? null,
    business_date_from: filters.businessDateFrom?.toISOString() ?? null,
    business_date_to: filters.businessDateTo?.toISOString() ?? null,
    without_business_date: filters.withoutBusinessDate ?? false,
    record_ids: [...recordIds].sort(),
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export function legacyArchiveAuditMetadata(filters: LegacyArchiveFilters, recordCount: number, result: string) {
  return {
    screen: filters.screen,
    source_table: filters.sourceTable,
    record_class: filters.recordClass ?? null,
    period_state: filters.periodState ?? null,
    business_date_from: filters.businessDateFrom?.toISOString() ?? null,
    business_date_to: filters.businessDateTo?.toISOString() ?? null,
    without_business_date: filters.withoutBusinessDate ?? false,
    record_count: recordCount,
    result,
  } as const;
}
