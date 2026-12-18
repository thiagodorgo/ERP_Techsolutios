import type { ColumnOption, DenseListSort } from "../../../components/dense-list";
import type { ExitQueue, ImpoundQueueFilter, LegalRestrictionType, ProcessExitDestinationType, ProcessesFilters, ProcessRestrictionFilter, ProcessSortField, ProcessStatusFilter } from "./processes.types";

// B-LEG-M01-02 — estado da lista de Processos (lógica pura, testável sem DOM). A página monta os filtros que vão ao
// SERVIDOR a partir daqui: a página escolhida vira offset, a coluna clicada vira sort_by/sort_dir, e a fila de
// liberados sem período mostra o aviso da janela padrão de 3 meses.

export const PROCESS_LIST_SCREEN_KEY = "patios-processos";

// Colunas da grade. Travadas nunca somem; as demais o usuário liga e desliga (lembrado por usuário).
export const PROCESS_COLUMN_OPTIONS: readonly ColumnOption[] = [
  { key: "vehicle", label: "Identificação", locked: true },
  // B-LEG-M01-04 (04b, passo 2 do C3) — Lacre opcional: a leitura corrente da coluna `sealNumber` (P-LACRE-1d = A), sem
  // rotular chegada comprovada.
  { key: "seal", label: "Lacre" },
  { key: "chassis", label: "N. Chassi" },
  { key: "brand", label: "Fabricante" },
  { key: "model", label: "Modelo" },
  { key: "color", label: "Cor" },
  { key: "vehicleType", label: "Tipo" },
  { key: "removalDocument", label: "Documento de remoção" },
  { key: "status", label: "Situação" },
  { key: "restrictions", label: "Restrições" },
  { key: "yard", label: "Pátio" },
  { key: "sectorUop", label: "Setor · UOP" },
  { key: "enteredAt", label: "Entrada" },
  { key: "days", label: "Dias" },
  { key: "releasedAt", label: "Saída" },
  { key: "entryCount", label: "Ent." },
  { key: "authority", label: "Autoridade solicitante" },
  { key: "actions", label: "Ações", locked: true },
];

// B-LEG-M01-04 (04b) — o padrão segue a opção A aprovada (`processos-3opcoes.reference.html`): placa, lacre, veículo,
// situação, restrições, pátio · setor, entrada e dias. As demais colunas continuam no seletor (nenhuma foi removida).
export const PROCESS_DEFAULT_COLUMNS: readonly string[] = ["seal", "brand", "model", "status", "restrictions", "yard", "sectorUop", "enteredAt", "days"];

// B-LEG-M01-03 (aceite 010) — visão alternativa mostra chassi e documento de remoção por linha, sem alterar dado.
// As travadas (vehicle, actions) entram sempre por resolveVisibleColumns.
export const PROCESS_ALTERNATE_COLUMNS: readonly string[] = ["chassis", "removalDocument"];

// Coluna da grade → campo ordenável do servidor (allowlist IMPOUND_SORT_FIELDS do backend). Coluna fora daqui não ordena.
export const PROCESS_SORT_FIELD_BY_COLUMN: Readonly<Record<string, ProcessSortField>> = {
  vehicle: "vehicle_plate",
  brand: "vehicle_brand",
  model: "vehicle_model",
  color: "vehicle_color",
  status: "status",
  enteredAt: "entered_at",
  authority: "origin_authority",
};

export type ProcessListState = {
  readonly queue: ImpoundQueueFilter;
  readonly status: ProcessStatusFilter;
  readonly yardId: string;
  // B-LEG-M12-12b — filtro por setor/filial da entrada (vai ao servidor como branch_id).
  readonly branchId?: string;
  readonly vehicleTypeId: string;
  readonly financialInstitutionId?: string;
  readonly financed?: boolean;
  readonly search: string;
  readonly authority: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly missingRequiredEntryPhotos: boolean;
  // B-LEG-M01-04 (04b) — filtro de restrição ativa (vai ao servidor como restriction_type).
  readonly restrictionType?: ProcessRestrictionFilter;
  readonly sort: DenseListSort | null;
  readonly page: number; // 1-based
  readonly pageSize: number;
};

export function buildProcessListFilters(state: ProcessListState): ProcessesFilters {
  const sortBy = state.sort ? PROCESS_SORT_FIELD_BY_COLUMN[state.sort.key] : undefined;
  return {
    status: state.status,
    yardId: state.yardId,
    branchId: state.branchId ?? "",
    vehicleTypeId: state.vehicleTypeId,
    financialInstitutionId: state.financialInstitutionId,
    financed: state.financed,
    plate: "",
    queue: state.queue,
    search: state.search,
    authority: state.authority,
    periodStart: state.periodStart,
    periodEnd: state.periodEnd,
    missingRequiredEntryPhotos: state.missingRequiredEntryPhotos,
    ...(state.restrictionType ? { restrictionType: state.restrictionType } : {}),
    limit: state.pageSize,
    offset: (Math.max(1, state.page) - 1) * state.pageSize,
    ...(sortBy && state.sort ? { sortBy, sortDir: state.sort.dir } : {}),
  };
}

export function createdProcessPhotoTarget(processId: string): string {
  return `/patios/processos/${encodeURIComponent(processId)}#vistoria-fotos`;
}

/** A fila de liberados sem período informado mostra só as saídas dos últimos 3 meses — e a tela avisa. */
export function showReleasedWindowNotice(queue: ImpoundQueueFilter, periodStart: string, periodEnd: string): boolean {
  return queue === "released" && !periodStart && !periodEnd;
}

// Fila vinda do endereço (`?fila=liberados`), para link direto a uma fila. Valor desconhecido = todas.
export function queueFromSearchParam(value: string | null): ImpoundQueueFilter {
  if (value === "liberados") return "released";
  if (value === "em-patio") return "in_yard";
  return "all";
}

// ─────────────── B-LEG-M01-04 (04b) — restrições, indicadores e números com fonte (EMENDA 04b-M, E-M.3) ───────────────

export { NO_RESTRICTION_TEXT, NO_SERVER_DATA } from "./processes.adapter";
export const NO_RESTRICTION_TITLE = "Nenhuma restrição registrada no sistema. Isso não quer dizer que o veículo esteja livre de restrição.";
export const NO_RESTRICTION_DETAIL = "Nenhuma restrição registrada no sistema. Isso não quer dizer que o veículo esteja livre de restrição: confira na ficha antes de liberar.";

// Rótulos dos tipos: os mesmos do servidor (LEGAL_RESTRICTION_TYPE_LABELS, impound.dto.ts).
export const RESTRICTION_TYPE_OPTIONS: readonly { readonly value: LegalRestrictionType; readonly label: string }[] = [
  { value: "RENAJUD", label: "Renajud" },
  { value: "FINANCING", label: "Financiamento" },
  { value: "THEFT", label: "Furto/Roubo" },
  { value: "BLOCK", label: "Bloqueio" },
  { value: "JUDICIAL_CASE", label: "Processo judicial" },
];

// Filtro de restrição: todas, qualquer tipo (ANY, fatia 04b-0) ou um tipo. SEM variante negativa (E7).
export const RESTRICTION_FILTER_OPTIONS: readonly { readonly value: ProcessRestrictionFilter; readonly label: string }[] = [
  { value: "", label: "Todas as restrições" },
  { value: "ANY", label: "Com restrição ativa (qualquer tipo)" },
  ...RESTRICTION_TYPE_OPTIONS,
];

export function restrictionFilterFromValue(value: string): ProcessRestrictionFilter {
  return RESTRICTION_FILTER_OPTIONS.find((option) => option.value === value)?.value ?? "";
}

/** Data local `AAAA-MM-DD` de hoje deslocada em `offsetDays` dias (as janelas de período que vão ao servidor). */
export function dayOffsetIso(today: Date, offsetDays: number): string {
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** Dias desde a entrada (campo `enteredAt` do servidor). Sem entrada, null. */
export function daysSince(enteredAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!enteredAt) return null;
  const entered = new Date(enteredAt);
  if (Number.isNaN(entered.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - entered.getTime()) / 86_400_000));
}

// Indicadores que FILTRAM a lista (D-PADRAO-BLOCOS-CLICAVEIS). Cada um é UMA consulta ao servidor; a contagem é o
// `pagination.total` da mesma consulta com limit=1.
export type ProcessIndicatorKey = "inYard" | "reception" | "restricted" | "judicial" | "over30" | "auction";

export const PROCESS_INDICATOR_LABELS: Readonly<Record<ProcessIndicatorKey, string>> = {
  inYard: "Em pátio",
  reception: "Em recepção",
  restricted: "Com restrição ativa",
  judicial: "Bloqueio judicial",
  over30: "Há mais de 30 dias",
  auction: "Elegíveis a leilão",
};

export function indicatorFilters(key: ProcessIndicatorKey, today: Date = new Date()): Partial<ProcessesFilters> {
  switch (key) {
    case "inYard":
      return { queue: "in_yard" };
    case "reception":
      return { status: "RECEPTION" };
    case "restricted":
      // UMA consulta com ANY (04b-0): cada processo uma vez, de qualquer tipo. Nunca a soma das consultas por tipo.
      return { queue: "in_yard", restrictionType: "ANY" };
    case "judicial":
      return { status: "JUDICIAL_HOLD" };
    case "over30":
      return { queue: "in_yard", periodField: "entry", periodEnd: dayOffsetIso(today, -31) };
    case "auction":
      return { status: "AUCTION_ELIGIBLE" };
  }
}

/**
 * Foco da lista (indicador, bloco, barra ou pátio clicado): a lista mostra o universo DAQUELA consulta. Fila, situação,
 * restrição e período manuais saem e entram os do foco (a mesma consulta que deu o número). Busca, pátio, setor,
 * ordenação e página ficam.
 */
export function applyListFocus(filters: ProcessesFilters, focus: Partial<ProcessesFilters> | null): ProcessesFilters {
  if (!focus) return filters;
  return { ...filters, queue: "all", status: "all", restrictionType: "", periodStart: "", periodEnd: "", periodField: undefined, ...focus };
}

// Tempo no pátio por faixa (opção B): uma consulta por janela de ENTRADA, sem soma entre elas.
export type YardAgeBand = { readonly key: string; readonly label: string; readonly from: number | null; readonly to: number | null };
export const YARD_AGE_BANDS: readonly YardAgeBand[] = [
  { key: "d0-7", label: "0 a 7", from: -7, to: null },
  { key: "d8-30", label: "8 a 30", from: -30, to: -8 },
  { key: "d31-60", label: "31 a 60", from: -60, to: -31 },
  { key: "d61-90", label: "61 a 90", from: -90, to: -61 },
  { key: "d90", label: "Mais de 90", from: null, to: -91 },
];

export function ageBandFilters(band: YardAgeBand, today: Date = new Date()): Partial<ProcessesFilters> {
  return {
    queue: "in_yard",
    periodField: "entry",
    ...(band.from !== null ? { periodStart: dayOffsetIso(today, band.from) } : {}),
    ...(band.to !== null ? { periodEnd: dayOffsetIso(today, band.to) } : {}),
  };
}

/** Entradas nos últimos 7 dias (opção B): UMA consulta com period_start = hoje − 7, pela data de entrada. */
export function lastSevenDaysFilters(today: Date = new Date()): Partial<ProcessesFilters> {
  return { periodField: "entry", periodStart: dayOffsetIso(today, -7) };
}

// ─────────────── B-LEG-M01-01 (fatia 01c) — filas de saída: Outros destinos (R) e Ordens judiciais (O) ───────────────
// Cada indicador e cada bloco é UMA consulta ao servidor na própria fila (limit=1, `pagination.total`); o clique aplica à
// lista exatamente os mesmos filtros. Indicador sem filtro no servidor não é clicável e mostra "Sem dado do servidor".

export type ExitIndicatorKey = "all" | "month" | "week" | "last90" | "authority" | "yard" | "judicial" | "over90";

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
