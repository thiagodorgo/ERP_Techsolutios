import { apiRequest } from "../../../../services/api/client";
import { adaptExternalLookupLimitPage, adaptExternalLookupLimitUpdate } from "./external-lookup.adapter";
import type {
  ExternalLookupApiContext,
  ExternalLookupLimitPage,
  ExternalLookupLimitQuery,
  ExternalLookupLimitUpdate,
} from "./external-lookup.types";

export async function listExternalLookupLimits(
  context: ExternalLookupApiContext,
  query: ExternalLookupLimitQuery = {},
): Promise<ExternalLookupLimitPage> {
  const params = new URLSearchParams({ limit: String(query.limit ?? 50) });
  if (query.cursor) params.set("cursor", query.cursor);
  const response = await apiRequest<unknown>(`/parties/external-lookups/limits?${params}`, context);
  return adaptExternalLookupLimitPage(response);
}

export async function setExternalLookupDailyLimit(
  context: ExternalLookupApiContext,
  userId: string,
  dailyLimit: number | null,
): Promise<ExternalLookupLimitUpdate> {
  const response = await apiRequest<unknown>(`/parties/external-lookups/limits/${encodeURIComponent(userId)}`, {
    ...context,
    method: "PUT",
    body: { daily_limit: dailyLimit },
  });
  return adaptExternalLookupLimitUpdate(response);
}
