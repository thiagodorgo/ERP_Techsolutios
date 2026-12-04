import { isMockMode } from "../../config/env";
import { ApiError, apiRequest } from "../../services/api/client";
import { emptyLegacyArchiveData, emptyLegacyHoldsData, type LegacyArchiveApiContext, type LegacyArchiveData, type LegacyArchiveFilters, type LegacyArchiveRecord, type LegacyHoldsData, type LegacyImportIssue } from "./legacy-archive.types";

// B-LEG-M14-08 — serviço frontend do arquivo e da área de espera. Modo mock → vazio honesto; 403 → estado
// "acesso não permitido"; erro real (rede/5xx) → fallback vazio. Nenhum registro é fabricado (D-007).

export async function listLegacyArchiveRecords(
  context: LegacyArchiveApiContext,
  filters: LegacyArchiveFilters,
  cursor?: string | null,
  limit = 50,
): Promise<LegacyArchiveData> {
  if (isMockMode()) return emptyLegacyArchiveData("mock");

  const query = new URLSearchParams({ screen: filters.screen, source_table: filters.sourceTable, limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  try {
    const payload = await apiRequest<{ data: readonly LegacyArchiveRecord[]; meta?: { next_cursor?: string | null } }>(
      `/legacy-archive/records?${query.toString()}`,
      context,
    );
    return {
      records: payload.data,
      nextCursor: payload.meta?.next_cursor ?? null,
      source: "api",
      stale: false,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return emptyLegacyArchiveData("forbidden");
    return emptyLegacyArchiveData("fallback");
  }
}

export async function listLegacyImportIssues(context: LegacyArchiveApiContext): Promise<LegacyHoldsData> {
  if (isMockMode()) return emptyLegacyHoldsData("mock");

  try {
    const payload = await apiRequest<{ data: readonly LegacyImportIssue[] }>("/legacy-import/issues", context);
    return { issues: payload.data, source: "api" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return emptyLegacyHoldsData("forbidden");
    return emptyLegacyHoldsData("fallback");
  }
}

export async function resolveLegacyImportIssue(
  context: LegacyArchiveApiContext,
  issueId: string,
  resolution: { readonly state: "resolved" | "accepted"; readonly resolutionNote: string },
): Promise<LegacyImportIssue> {
  const payload = await apiRequest<{ data: LegacyImportIssue }>(`/legacy-import/issues/${encodeURIComponent(issueId)}/resolve`, {
    ...context,
    method: "POST",
    body: { state: resolution.state, resolution_note: resolution.resolutionNote },
  });
  return payload.data;
}
