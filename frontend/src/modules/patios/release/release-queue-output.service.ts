import { apiBlobRequest } from "../../../services/api/client";
import { downloadReportResponses, type ReportFile } from "../../process-reports/process-reports.service";
import type { ImpoundStatus } from "../processes/processes.types";

const REPORT_PATH = "/reports/release-queue";

export type ReleaseQueueOutputFormat = "xlsx" | "print";
export type ReleaseQueueOutputFilters = {
  readonly includeEligible: boolean;
  readonly status?: ImpoundStatus;
  readonly yardId?: string;
  readonly authority?: string;
  readonly restrictionType?: "ANY";
  readonly search: string;
};

export function releaseQueueQuery(filters: ReleaseQueueOutputFilters): URLSearchParams {
  const query = new URLSearchParams({ include_eligible: String(filters.includeEligible) });
  if (filters.status) query.set("status", filters.status);
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.authority !== undefined) query.set("authority", filters.authority);
  if (filters.restrictionType) query.set("restriction_type", filters.restrictionType);
  if (filters.search.trim()) query.set("search", filters.search.trim());
  return query;
}

export function downloadReleaseQueue(
  filters: ReleaseQueueOutputFilters,
  format: ReleaseQueueOutputFormat,
  context: Parameters<typeof apiBlobRequest>[1],
  signal: AbortSignal,
): Promise<ReportFile> {
  const query = releaseQueueQuery(filters);
  query.set("format", format);

  const options = { ...context, signal, authScope: {} };
  const name = format === "print" ? "liberacoes.html" : "liberacoes.xlsx";
  return downloadReportResponses(
    () => apiBlobRequest(`${REPORT_PATH}/export?${query}`, options),
    (id) => apiBlobRequest(`${REPORT_PATH}/exports/${encodeURIComponent(id)}`, options),
    name,
  );
}
