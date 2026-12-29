import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { LegacyArchiveApiContext, LegacyArchiveRecord, LegacyArchiveSummary } from "../../legacy-archive/legacy-archive.types";
import { archiveLine, FINANCIAL_ARCHIVE_SOURCES, type ArchiveLine, type ArchiveSourceView } from "./financial-archive.fields";

// B-LEG-M04-07 (07g) — leitura do financeiro do sistema antigo pelas rotas do acervo. Só GET. As três permissões são as
// que o servidor confere; ele também recorta por pátio e deixa de fora a fonte que o perfil não alcança.

export const FINANCIAL_ARCHIVE_PERMISSIONS = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"] as const;

export type ArchiveFilters = { readonly from?: string; readonly to?: string };
export type ArchivePage = { readonly lines: readonly ArchiveLine[]; readonly total: number | null; readonly nextCursor: string | null };

/** Quantidade por fonte, contada no servidor. Fonte que não veio na resposta não é oferecida. */
export async function countFinancialArchive(context: LegacyArchiveApiContext): Promise<ReadonlyMap<string, number>> {
  if (isMockMode()) return new Map();
  const { data } = await apiRequest<{ data: LegacyArchiveSummary }>("/legacy-archive/summary?screen=finance", context);
  const known = new Set(FINANCIAL_ARCHIVE_SOURCES.map((source) => source.key));
  return new Map(data.sources.filter((source) => known.has(source.key)).map((source) => [source.key, source.total]));
}

export async function listFinancialArchive(
  context: LegacyArchiveApiContext,
  source: ArchiveSourceView,
  filters: ArchiveFilters,
  page: { readonly limit: number; readonly cursor: string | null },
): Promise<ArchivePage> {
  if (isMockMode()) return { lines: [], total: 0, nextCursor: null };
  const query = new URLSearchParams({ screen: "finance", source_table: source.key, limit: String(page.limit) });
  if (filters.from) query.set("business_date_from", filters.from);
  if (filters.to) query.set("business_date_to", filters.to);
  if (page.cursor) query.set("cursor", page.cursor);
  const payload = await apiRequest<{ data: readonly LegacyArchiveRecord[]; meta?: { next_cursor?: string | null; total?: number | null } }>(`/legacy-archive/records?${query.toString()}`, context);
  return {
    lines: payload.data.map((record) => archiveLine(source, record)),
    total: typeof payload.meta?.total === "number" ? payload.meta.total : null,
    nextCursor: payload.meta?.next_cursor ?? null,
  };
}
