import { saoPauloDayBoundary } from "../../../lib/sao-paulo-day";
import type { FiscalDocumentsFilterQuery } from "./fiscal-documents.service";
import type { FiscalDocumentStatus, FiscalSort } from "./fiscal-documents.types";

// B-LEG-M07-07 (07b) — o filtro da tela "Documentos fiscais" mora no endereço: recarregar, voltar da ficha do processo ou
// abrir o link mostra a mesma lista. Valor que a tela não conhece é descartado, nunca enviado ao servidor.

export type FiscalFilter = {
  readonly status: FiscalDocumentStatus | null;
  readonly yardId: string | null;
  readonly archived: boolean;
  /** Dias civis (AAAA-MM-DD) digitados; o período só vale com os dois, em ordem. */
  readonly from: string;
  readonly to: string;
  readonly q: string;
  readonly sort: FiscalSort;
};

export const DEFAULT_FISCAL_SORT: FiscalSort = "issued_at:desc";
export const EMPTY_FISCAL_FILTER: FiscalFilter = { status: null, yardId: null, archived: false, from: "", to: "", q: "", sort: DEFAULT_FISCAL_SORT };
export const FISCAL_SEARCH_MAX = 100;

const STATUS_PARAM: Readonly<Partial<Record<FiscalDocumentStatus, string>>> = {
  PROCESSING: "em-processamento",
  CONFIRMED: "emitidas",
  REJECTED: "rejeitadas",
  CANCELLING: "em-cancelamento",
  CANCELLED: "canceladas",
};
const SORT_PARAM: Readonly<Record<string, FiscalSort>> = {
  "emissao-antiga": "issued_at:asc",
  "numero-crescente": "number:asc",
  "numero-decrescente": "number:desc",
  "menor-valor": "amount_cents:asc",
  "maior-valor": "amount_cents:desc",
  "situacao-crescente": "status:asc",
  "situacao-decrescente": "status:desc",
};
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const civilDay = (value: string | null): string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? value : "";
};

export function readFiscalFilter(search: string): { readonly filter: FiscalFilter; readonly page: number } {
  const params = new URLSearchParams(search);
  const status = (Object.keys(STATUS_PARAM) as FiscalDocumentStatus[]).find((key) => STATUS_PARAM[key] === params.get("situacao")) ?? null;
  const yardId = params.get("patio");
  const page = params.get("pagina") ?? "";
  return {
    filter: {
      status,
      yardId: yardId && UUID.test(yardId) ? yardId : null,
      archived: params.get("arquivadas") === "sim",
      from: civilDay(params.get("de")),
      to: civilDay(params.get("ate")),
      q: (params.get("busca") ?? "").trim().slice(0, FISCAL_SEARCH_MAX),
      sort: SORT_PARAM[params.get("ordem") ?? ""] ?? DEFAULT_FISCAL_SORT,
    },
    page: /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1,
  };
}

/** O endereço com este filtro; o que não é da lista (o processo) fica como está. */
export function writeFiscalFilter(search: string, filter: FiscalFilter, page: number): string {
  const params = new URLSearchParams(search);
  const put = (key: string, value: string | null | undefined) => (value ? params.set(key, value) : params.delete(key));
  put("situacao", filter.status && STATUS_PARAM[filter.status]);
  put("patio", filter.yardId);
  put("arquivadas", filter.archived ? "sim" : null);
  put("de", filter.from);
  put("ate", filter.to);
  put("busca", filter.q);
  put("ordem", Object.keys(SORT_PARAM).find((key) => SORT_PARAM[key] === filter.sort));
  put("pagina", page > 1 ? String(page) : null);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export type FiscalPeriod = { readonly from: string; readonly to: string };

/** O período que está valendo na lista. */
export function appliedPeriod({ from, to }: FiscalPeriod): FiscalPeriod | null {
  return from && to && from <= to ? { from, to } : null;
}

export function fiscalPeriodProblem({ from, to }: FiscalPeriod): string | null {
  if (Boolean(from) !== Boolean(to)) return "Preencha as duas datas para filtrar por período.";
  return from > to ? "A data inicial vem depois da final. Ajuste o período." : null;
}

export function fiscalFilterQuery(filter: FiscalFilter, processId: string | undefined): FiscalDocumentsFilterQuery {
  const period = appliedPeriod(filter);
  return {
    status: filter.status,
    yardId: filter.yardId,
    archived: filter.archived,
    processId,
    q: filter.q,
    ...(period ? { issuedFrom: saoPauloDayBoundary(period.from, "start")!, issuedTo: saoPauloDayBoundary(period.to, "end")! } : {}),
    ...(filter.sort === DEFAULT_FISCAL_SORT ? {} : { sort: filter.sort }),
  };
}

export const CHART_DAYS = 30;
export const CHART_MAX_DAYS = 92;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const length = ({ from, to }: FiscalPeriod) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

/**
 * Os dias que o gráfico mostra. Escolher UM dia (o clique na coluna) filtra a lista e deixa o gráfico inteiro, para trocar
 * de dia sem voltar. `null` = período maior do que o gráfico comporta.
 */
export function chartPeriod(filter: FiscalPeriod, today: string): FiscalPeriod | null {
  const last = { from: shift(today, 1 - CHART_DAYS), to: today };
  const period = appliedPeriod(filter);
  if (!period) return last;
  if (period.from !== period.to) return length(period) > CHART_MAX_DAYS ? null : period;
  return period.from >= last.from && period.to <= last.to ? last : { from: shift(period.to, 1 - CHART_DAYS), to: period.to };
}
