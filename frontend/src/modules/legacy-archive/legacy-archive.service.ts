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
  type LegacyHoldsFilter,
  type LegacyImportIssue,
  type LegacyImportIssueSummary,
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
  const q = filters.q?.trim() ?? "";
  if (q.length >= 2 && q.length <= 80) query.set("q", q);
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

// B-LEG-M02-15 15d — contadores declarado × achado pela ORIGEM (vale para vistoria antiga sem registro nem processo).
// Busca exata: tipo de vistoria + código antigo. 404 é a resposta única do servidor para "não existe" e "fora do alcance".
export async function getLegacyArchiveOriginCounters(context: LegacyArchiveApiContext, sourceTable: string, sourceKey: string): Promise<unknown[]> {
  if (isMockMode()) return [];
  const query = new URLSearchParams({ sourceSystem: "patio_legacy", sourceTable, sourceKey });
  try {
    const payload = await apiRequest<{ data?: unknown[] }>(`/legacy-archive/media-counters?${query.toString()}`, context);
    return payload.data ?? [];
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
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

// B-GRV-CARGA-EXCLUIDOS F5 — a lista da área de espera com o filtro NO SERVIDOR (`issue_code`, o mesmo predicado do
// cartão de motivo) e o `summary` da resposta. O resumo só vem para ator de alcance organizacional; sem a chave,
// `summary` fica `null` e a tela não desenha número algum (D-007: nada é contado nem somado no frontend).
export async function listLegacyImportIssues(context: LegacyArchiveApiContext, filter: LegacyHoldsFilter = {}): Promise<LegacyHoldsData> {
  if (isMockMode()) return emptyLegacyHoldsData("mock");

  try {
    const query = new URLSearchParams();
    if (filter.issueCode) query.set("issue_code", filter.issueCode);
    if (filter.batchId) query.set("batch_id", filter.batchId);
    if (filter.origin) query.set("origin", filter.origin);
    if (filter.situation) query.set("situation", filter.situation);
    const qs = query.toString();
    const payload = await apiRequest<{
      data: readonly LegacyImportIssue[];
      summary?: LegacyImportIssueSummary | null;
      view?: LegacyHoldsData["view"];
    }>(
      `/legacy-import/issues${qs ? `?${qs}` : ""}`,
      context,
    );
    return { issues: payload.data, summary: payload.summary ?? null, view: payload.view, source: "api" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return emptyLegacyHoldsData("forbidden");
    return emptyLegacyHoldsData("fallback");
  }
}

/**
 * B-GRV-CARGA-EXCLUIDOS F5 — leitura de UM registro do arquivo pelo ID opaco (`archiveRecordId` do DTO da pendência),
 * o fluxo do "Abrir no arquivo". A rota do servidor exige a tela e a origem na query (`readGates` de
 * `legacy-archive.routes.ts`); as duas vêm do item da pendência, nunca da chave antiga nem de placa. Falha real →
 * estado neutro (403 = "forbidden"; o resto = "fallback"), como no restante do módulo.
 */
export type LegacyArchiveRecordLookup =
  | { readonly record: LegacyArchiveRecord; readonly source: "api" }
  | { readonly record: null; readonly source: "mock" | "forbidden" | "fallback" };

export async function getLegacyArchiveRecord(
  context: LegacyArchiveApiContext,
  input: { readonly recordId: string; readonly screen: LegacyArchiveScreen; readonly sourceTable: string },
): Promise<LegacyArchiveRecordLookup> {
  if (isMockMode()) return { record: null, source: "mock" };
  const query = new URLSearchParams({ screen: input.screen, source_table: input.sourceTable });
  try {
    const payload = await apiRequest<{ data: LegacyArchiveRecord }>(
      `/legacy-archive/records/${encodeURIComponent(input.recordId)}?${query.toString()}`,
      context,
    );
    return { record: payload.data, source: "api" };
  } catch (error) {
    return { record: null, source: legacySummaryFailureSource(error) };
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

export async function completeLegacyHold(
  context: LegacyArchiveApiContext,
  issueId: string,
  kind: "yard" | "user",
  answers: Readonly<Record<string, string>>,
  confirmSharedAccount: boolean,
): Promise<void> {
  const { yardLegacyIds, ...text } = answers;
  const body = kind === "user" ? { kind, answers: {
    ...text, ...(yardLegacyIds && { yardLegacyIds: yardLegacyIds.split(",").map((id) => id.trim()) }),
  } } : { answers, confirmSharedAccount };
  await apiRequest("/legacy-import/holds/" + encodeURIComponent(issueId) + "/complete", {
    ...context, method: "POST", body,
  });
}

export type LegacyYardLoadPreview = {
  readonly tables: readonly { readonly sourceTable: string; readonly sourceCount: number; readonly holdCount: number }[];
};
export type LegacyYardLoad = {
  readonly rowsRead: string;
  readonly rowsWritten: string;
  readonly rowsHeld: string;
  /** Caminho da janela de completar cadastro; só vem para quem pode completar e quando ficou pendência. */
  readonly completionPath?: string;
};

/** Confere (`dryRun`, sem gravar) ou puxa um pátio do sistema antigo. */
export function runLegacyYardLoad(context: LegacyArchiveApiContext, yardCode: string, dryRun: true): Promise<LegacyYardLoadPreview>;
export function runLegacyYardLoad(context: LegacyArchiveApiContext, yardCode: string, dryRun: false): Promise<LegacyYardLoad>;
export async function runLegacyYardLoad(context: LegacyArchiveApiContext, yardCode: string, dryRun: boolean): Promise<LegacyYardLoadPreview | LegacyYardLoad> {
  const payload = await apiRequest<{ data: LegacyYardLoadPreview | LegacyYardLoad }>("/legacy-import/run", {
    ...context, method: "POST", body: { targetYardLegacyId: yardCode, dryRun },
  });
  return payload.data;
}
