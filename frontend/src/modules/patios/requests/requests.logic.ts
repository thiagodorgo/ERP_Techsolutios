import type { RemovalItem, RemovalListQuery, RemovalPage, RemovalStatus } from "./requests.types";

// Os quatro indicadores que filtram a lista (D-PADRAO-BLOCOS-CLICAVEIS). O servidor filtra por situação e por "falta
// dado"; "informação nova" e "sem pátio" são lidos da própria fila carregada, e só viram número quando ela veio inteira.

export type IndicatorKey = "novos" | "informacao" | "semPatio" | "incompletos";

export const INDICATOR_LABELS: Readonly<Record<IndicatorKey, string>> = {
  novos: "Novos",
  informacao: "Com informação nova",
  semPatio: "Sem pátio definido",
  incompletos: "Incompletos",
};

export function queryFor(focus: IndicatorKey | null, status: RemovalStatus | ""): RemovalListQuery {
  if (focus === "novos" || focus === "semPatio") return { status: "OPEN" };
  if (focus === "incompletos") return { pending: true };
  if (focus === "informacao") return {};
  return status ? { status } : {};
}

export function matchesFocus(item: RemovalItem, focus: IndicatorKey | null): boolean {
  if (focus === "informacao") return item.hasNewInfo;
  if (focus === "semPatio") return item.yardId === null;
  return true;
}

export const NO_YARD = "sem-patio";

export type ClientFilters = { readonly yardId: string; readonly from: string; readonly to: string };

/** Pátio e período do pedido (datas do campo, no fuso de quem está na tela). */
export function matchesFilters(item: RemovalItem, filters: ClientFilters): boolean {
  if (filters.yardId === NO_YARD && item.yardId !== null) return false;
  if (filters.yardId && filters.yardId !== NO_YARD && item.yardId !== filters.yardId) return false;
  if (!filters.from && !filters.to) return true;
  const day = localDay(item.requestedAt);
  return day !== "" && (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
}

export function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type IndicatorCounts = Readonly<Record<IndicatorKey, number | null>>;

/**
 * `null` = o número não é conhecido (a fila não veio inteira). Informação nova vem primeiro na ordem do servidor: se a
 * página já mostra um pedido sem ela, todos os que têm estão na página.
 */
export function indicatorCounts(open: RemovalPage, all: RemovalPage, incomplete: RemovalPage): IndicatorCounts {
  const openWhole = open.items.length >= open.total;
  const infoWhole = all.items.length >= all.total || all.items.some((item) => !item.hasNewInfo);
  return {
    novos: open.total,
    informacao: infoWhole ? all.items.filter((item) => item.hasNewInfo).length : null,
    semPatio: openWhole ? open.items.filter((item) => item.yardId === null).length : null,
    incompletos: incomplete.total,
  };
}
