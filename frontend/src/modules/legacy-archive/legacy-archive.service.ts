import { isMockMode } from "../../config/env";
import { ApiError, apiRequest } from "../../services/api/client";
import {
  emptyLegacyArchiveData,
  emptyLegacyArchiveSummaryData,
  emptyLegacyHoldsData,
  type LegacyArchiveApiContext,
  type LegacyArchiveData,
  type LegacyArchiveFilters,
  type LegacyArchiveRecord,
  type LegacyArchiveScreen,
  type LegacyArchiveSummary,
  type LegacyArchiveSummaryData,
  type LegacyHoldsData,
  type LegacyImportIssue,
  type LegacyPeopleFilter,
} from "./legacy-archive.types";

// B-LEG-M14-08 — serviço frontend do arquivo e da área de espera. Modo mock → vazio honesto; 403 → estado
// "acesso não permitido"; erro real (rede/5xx) → fallback vazio. Nenhum registro é fabricado (D-007).

// B-LEG-M11-08b — a falha de leitura do acervo: 403 = "acesso não permitido"; qualquer outra (404, rede, 5xx) = o erro
// neutro, nunca "acesso não permitido" nem lista vazia que pareça resposta (T-T3(c)).
export function legacySummaryFailureSource(error: unknown): "forbidden" | "fallback" {
  return error instanceof ApiError && error.status === 403 ? "forbidden" : "fallback";
}

/** Os filtros de pessoas na query da lista; a busca só vai com 2 a 80 caracteres (o validador do servidor). */
export function legacyPeopleQuery(query: URLSearchParams, people: LegacyPeopleFilter | undefined): void {
  if (!people) return;
  if (people.situation) query.set("situation", people.situation);
  if (people.profileCompany !== undefined && people.profileLevel !== undefined) {
    query.set("profile_company", people.profileCompany);
    query.set("profile_level", people.profileLevel);
  }
  const q = people.q?.trim() ?? "";
  if (q.length >= 2 && q.length <= 80) query.set("q", q);
  if (people.destination && people.destination.length > 0) query.set("destination", people.destination.join(","));
  if (people.accessMonth) query.set("access_month", people.accessMonth);
}

export async function listLegacyArchiveRecords(
  context: LegacyArchiveApiContext,
  filters: LegacyArchiveFilters,
  cursor?: string | null,
  limit = 50,
): Promise<LegacyArchiveData> {
  if (isMockMode()) return emptyLegacyArchiveData("mock");

  const query = new URLSearchParams({ screen: filters.screen, source_table: filters.sourceTable, limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  if (filters.recordClass) query.set("record_class", filters.recordClass);
  legacyPeopleQuery(query, filters.people);
  try {
    const payload = await apiRequest<{ data: readonly LegacyArchiveRecord[]; meta?: { next_cursor?: string | null; total?: number | null } }>(
      `/legacy-archive/records?${query.toString()}`,
      context,
    );
    return {
      records: payload.data,
      nextCursor: payload.meta?.next_cursor ?? null,
      source: "api",
      stale: false,
      total: typeof payload.meta?.total === "number" ? payload.meta.total : null,
    };
  } catch (error) {
    return emptyLegacyArchiveData(legacySummaryFailureSource(error));
  }
}

// B-LEG-M02-15 15c-b — contadores declarado × achado do registro (vistorias antigas), pelo detalhe do acervo. A falha sobe
// para quem mostra: recusa e erro não viram "sem contagem".
export async function getLegacyArchiveMediaCounters(context: LegacyArchiveApiContext, record: LegacyArchiveRecord): Promise<unknown[]> {
  if (isMockMode()) return [];
  const query = new URLSearchParams({ screen: "yard", source_table: record.sourceTable, include_media_counters: "true" });
  const payload = await apiRequest<{ data?: { media_counters?: unknown[] } }>(`/legacy-archive/records/${encodeURIComponent(record.id)}?${query.toString()}`, context);
  return payload.data?.media_counters ?? [];
}

// B-LEG-M11-08b — os números do recorte (indicadores, abas, gráficos, blocos de destino). Modo mock → vazio honesto.
export async function getLegacyArchiveSummary(context: LegacyArchiveApiContext, screen: LegacyArchiveScreen): Promise<LegacyArchiveSummaryData> {
  if (isMockMode()) return emptyLegacyArchiveSummaryData("mock");
  try {
    const payload = await apiRequest<{ data: LegacyArchiveSummary }>(`/legacy-archive/summary?${new URLSearchParams({ screen }).toString()}`, context);
    return { summary: payload.data, source: "api", stale: false };
  } catch (error) {
    return emptyLegacyArchiveSummaryData(legacySummaryFailureSource(error));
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
