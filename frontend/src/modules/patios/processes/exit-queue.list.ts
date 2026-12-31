import type { ExitQueue, ProcessExitDestinationType, ProcessesFilters } from "./processes.types";

// B-LEG-M01-01 (fatia 01c) — lógica pura das filas de saída. Arquivo próprio (e não processes.list.ts) para o fecho de
// imports das telas de saída não arrastar o seletor de colunas da lista de Processos (a catraca B-PADRAO-00 mede o fecho).
export { NO_SERVER_DATA } from "./processes.adapter";

/** Data local (AAAA-MM-DD) deslocada em dias; mesma regra do `dayOffsetIso` da lista de Processos. */
function dayOffsetIso(today: Date, offsetDays: number): string {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

// ─────────────── B-LEG-M01-01 (fatia 01c) — filas de saída: Outros destinos (R) e Ordens judiciais (O) ───────────────
// Cada indicador e cada bloco é UMA consulta ao servidor na própria fila (limit=1, `pagination.total`); o clique aplica à
// lista exatamente os mesmos filtros. Indicador sem filtro no servidor não é clicável e mostra "Sem dado do servidor".

export type ExitIndicatorKey = "all" | "month" | "week" | "last90" | "authority" | "yard" | "judicial" | "over90" | "termPending";

export const EXIT_INDICATOR_LABELS: Readonly<Record<ExitQueue, Partial<Record<ExitIndicatorKey, string>>>> = {
  other_destinations: {
    all: "Todas as saídas",
    month: "Neste mês",
    authority: "Para órgão público",
    yard: "Para outro pátio",
    judicial: "Por ordem judicial",
    week: "Saídas nos últimos 7 dias",
  },
  judicial: {
    all: "Retiradas por ordem judicial",
    month: "Neste mês",
    over90: "Mais de 90 dias no pátio",
    termPending: "Termo de liberação a imprimir",
    last90: "Nos últimos 90 dias",
  },
};

/** Primeiro dia do mês corrente (data local, AAAA-MM-DD). */
export function firstDayOfMonthIso(today: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;
}

/** Os filtros de um indicador da fila. `null` = o servidor não tem esse filtro (indicador sem número, não clicável). */
export function exitIndicatorFilters(queue: ExitQueue, key: ExitIndicatorKey, today: Date = new Date()): Partial<ProcessesFilters> | null {
  const base: Partial<ProcessesFilters> = { queue };
  switch (key) {
    case "all":
      return base;
    case "month":
      return { ...base, periodField: "exit", periodStart: firstDayOfMonthIso(today), periodEnd: dayOffsetIso(today, 0) };
    case "week":
      return { ...base, periodField: "exit", periodStart: dayOffsetIso(today, -6), periodEnd: dayOffsetIso(today, 0) };
    case "last90":
      return { ...base, periodField: "exit", periodStart: dayOffsetIso(today, -89), periodEnd: dayOffsetIso(today, 0) };
    case "authority":
      return queue === "other_destinations" ? { ...base, destinationType: "AUTHORITY" } : null;
    case "yard":
      return queue === "other_destinations" ? { ...base, destinationType: "SAME_TENANT_YARD" } : null;
    case "judicial":
      return queue === "other_destinations" ? { ...base, exitKind: "JUDICIAL" } : null;
    case "termPending":
      return queue === "judicial" ? { ...base, termPending: true } : null;
    case "over90":
      return { ...base, yardDaysMin: 91 };
    default:
      return null;
  }
}

/** Faixas de dias no pátio do agregado do servidor (chave → limites da lista). Chave desconhecida = não filtra. */
const YARD_DAY_RANGES: Readonly<Record<string, { readonly min: number; readonly max?: number }>> = {
  "0_7": { min: 0, max: 7 },
  "8_30": { min: 8, max: 30 },
  "0_30": { min: 0, max: 30 },
  "31_60": { min: 31, max: 60 },
  "61_90": { min: 61, max: 90 },
  over_90: { min: 91 },
};

export function yardDaysFilters(bucketKey: string): Partial<ProcessesFilters> | null {
  const range = YARD_DAY_RANGES[bucketKey];
  if (!range) return null;
  return range.max === undefined ? { yardDaysMin: range.min } : { yardDaysMin: range.min, yardDaysMax: range.max };
}

const DESTINATION_TYPES_FILTERABLE: readonly ProcessExitDestinationType[] = ["AUTHORITY", "SAME_TENANT_YARD", "REPAIR", "THEFT_REPORT", "OTHER"];

/** Barra "Para onde foram": o destino (ou a ordem judicial) vira filtro de servidor. Chave desconhecida = não filtra. */
export function destinationFilters(bucketKey: string): Partial<ProcessesFilters> | null {
  if (bucketKey === "JUDICIAL") return { exitKind: "JUDICIAL" };
  return DESTINATION_TYPES_FILTERABLE.includes(bucketKey as ProcessExitDestinationType)
    ? { destinationType: bucketKey as ProcessExitDestinationType }
    : null;
}

/** Coluna de um mês do agregado ("AAAA-MM") → janela de saída daquele mês. */
export function monthFilters(month: string): Partial<ProcessesFilters> | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const last = new Date(year, monthIndex + 1, 0).getDate();
  return { periodField: "exit", periodStart: `${match[1]}-${match[2]}-01`, periodEnd: `${match[1]}-${match[2]}-${String(last).padStart(2, "0")}` };
}

const MONTH_NAMES = ["jan.", "fev.", "mar.", "abr.", "mai.", "jun.", "jul.", "ago.", "set.", "out.", "nov.", "dez."];
const MONTH_NAMES_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export function monthShortLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  return match ? MONTH_NAMES[Number(match[2]) - 1] ?? month : month;
}

export function monthLongLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  return match ? `${MONTH_NAMES_LONG[Number(match[2]) - 1] ?? month} de ${match[1]}` : month;
}

/** Os filtros do foco valem SOBRE a fila da página: o foco troca só os filtros de saída e o período. */
export function applyExitFocus(filters: ProcessesFilters, focus: Partial<ProcessesFilters> | null): ProcessesFilters {
  if (!focus) return filters;
  return {
    ...filters,
    exitKind: undefined,
    destinationType: undefined,
    yardDaysMin: undefined,
    yardDaysMax: undefined,
    periodStart: "",
    periodEnd: "",
    periodField: undefined,
    ...focus,
    queue: filters.queue,
  };
}

/** Dias no pátio, da entrada à saída (as duas datas do servidor). Sem uma delas, null. */
export function daysUntilExit(enteredAt: string | null | undefined, exitAt: string | null | undefined): number | null {
  if (!enteredAt || !exitAt) return null;
  const entered = new Date(enteredAt);
  const exited = new Date(exitAt);
  if (Number.isNaN(entered.getTime()) || Number.isNaN(exited.getTime())) return null;
  return Math.max(0, Math.floor((exited.getTime() - entered.getTime()) / 86_400_000));
}
