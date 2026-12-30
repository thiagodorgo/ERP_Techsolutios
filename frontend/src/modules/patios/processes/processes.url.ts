// Estado da lista de Processos no endereço (mesmo jeito de `NotificacoesPage`: `URLSearchParams` gravado com `replace`),
// para abrir a ficha e voltar sem perder o que estava filtrado. Valor desconhecido é ignorado. Só entram filtros da
// lista: a busca é a do servidor (placa, chassi, RENAVAM, documento de remoção, veículo, autoridade), sem dado de pessoa.
import { NFSE_FILTER_LABELS, NFSE_LIST_FILTERS } from "./nfse-list";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../../../components/dense-list";
import type { DenseListSort } from "../../../components/dense-list";
import { STATUS_OPTIONS } from "./processes.adapter";
import {
  ageBandFilters,
  AWAITING_RECEIPT_FILTERS,
  AWAITING_RECEIPT_LABEL,
  indicatorFilters,
  lastSevenDaysFilters,
  PROCESS_INDICATOR_LABELS,
  PROCESS_SORT_FIELD_BY_COLUMN,
  queueFromSearchParam,
  RESTRICTION_TYPE_OPTIONS,
  restrictionFilterFromValue,
  YARD_AGE_BANDS,
} from "./processes.list";
import type { ProcessIndicatorKey } from "./processes.list";
import type { ImpoundQueueFilter, PersonGap, ProcessesFilters, ProcessRestrictionFilter, ProcessStatusFilter } from "./processes.types";

export type ProcessListUrlState = {
  readonly search: string;
  readonly queue: ImpoundQueueFilter;
  readonly status: ProcessStatusFilter;
  readonly restriction: ProcessRestrictionFilter;
  readonly yardId: string;
  readonly sectorId: string;
  readonly uopId: string;
  readonly supplierId: string;
  readonly towDriverId: string;
  readonly vehicleTypeId: string;
  readonly financialInstitutionId: string;
  readonly financed: boolean;
  readonly authority: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly missingPhotos: boolean;
  readonly personGap: PersonGap | null;
  readonly sort: DenseListSort | null;
  readonly page: number;
  readonly pageSize: number;
};

export type UrlFocus = { readonly key: string; readonly label: string; readonly filters: Partial<ProcessesFilters> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const QUEUE_PARAM: Partial<Record<ImpoundQueueFilter, string>> = { released: "liberados", in_yard: "em-patio" };
const DEFAULT_SORT: DenseListSort = { key: "enteredAt", dir: "desc" };

function readSort(value: string | null): DenseListSort {
  const [key, dir] = (value ?? "").split(".");
  return key && Object.hasOwn(PROCESS_SORT_FIELD_BY_COLUMN, key) && (dir === "asc" || dir === "desc") ? { key, dir } : DEFAULT_SORT;
}

export function readProcessListUrl(params: URLSearchParams): ProcessListUrlState {
  const text = (name: string) => (params.get(name) ?? "").slice(0, 120);
  const id = (name: string) => (UUID.test(params.get(name) ?? "") ? params.get(name)! : "");
  const date = (name: string) => (DATE.test(params.get(name) ?? "") ? params.get(name)! : "");
  const status = STATUS_OPTIONS.find((option) => option.value === params.get("situacao"))?.value ?? "all";
  const personGap = params.get("pessoa");
  const page = Number(params.get("pagina") ?? "1");
  const pageSize = Number(params.get("por_pagina"));
  const financialInstitutionId = id("financeira");
  return {
    search: text("q"),
    queue: queueFromSearchParam(params.get("fila")),
    status,
    restriction: restrictionFilterFromValue(params.get("restricao") ?? ""),
    yardId: id("patio"),
    sectorId: id("setor"),
    // A lista de UOPs é a do pátio: sem pátio no endereço, a UOP não vale.
    uopId: id("patio") ? id("uop") : "",
    supplierId: id("prestador"),
    towDriverId: id("guincheiro"),
    vehicleTypeId: id("tipo"),
    financialInstitutionId,
    financed: params.get("financiado") === "sim" || Boolean(financialInstitutionId),
    authority: text("autoridade"),
    periodStart: date("periodo_de"),
    periodEnd: date("periodo_ate"),
    missingPhotos: params.get("sem_foto") === "sim",
    personGap: personGap === "missing_owner" || personGap === "owner_missing_address" ? personGap : null,
    sort: readSort(params.get("ordem")),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    pageSize: (PAGE_SIZE_OPTIONS as readonly number[]).includes(pageSize) ? pageSize : DEFAULT_PAGE_SIZE,
  };
}

export function writeProcessListUrl(state: ProcessListUrlState, focus: UrlFocus | null): URLSearchParams {
  const params = new URLSearchParams();
  const put = (name: string, value: string | false | null | undefined) => {
    if (value) params.set(name, value);
  };
  if (focus?.key === "panel-deeplink") {
    params.set("origem", "painel");
    const field = focus.filters.periodField;
    put("periodo_campo", field === "exit" ? "saida" : field === "entry" ? "entrada" : null);
  } else put("cartao", focus?.key);
  put("q", state.search);
  put("fila", QUEUE_PARAM[state.queue]);
  put("situacao", state.status !== "all" && state.status);
  put("restricao", state.restriction);
  put("patio", state.yardId);
  put("setor", state.sectorId);
  put("uop", state.uopId);
  put("prestador", state.supplierId);
  put("guincheiro", state.towDriverId);
  put("tipo", state.vehicleTypeId);
  put("financeira", state.financialInstitutionId);
  put("financiado", state.financed && !state.financialInstitutionId && "sim");
  put("autoridade", state.authority);
  put("periodo_de", state.periodStart);
  put("periodo_ate", state.periodEnd);
  put("sem_foto", state.missingPhotos && "sim");
  put("pessoa", state.personGap);
  put("ordem", state.sort && (state.sort.key !== DEFAULT_SORT.key || state.sort.dir !== DEFAULT_SORT.dir) && `${state.sort.key}.${state.sort.dir}`);
  put("pagina", state.page > 1 && String(state.page));
  put("por_pagina", state.pageSize !== DEFAULT_PAGE_SIZE && String(state.pageSize));
  return params;
}

/** O cartão, bloco, barra ou pátio que estava ligado, refeito a partir da chave. Chave desconhecida = nenhum. */
export function focusFromCardKey(key: string | null, today: Date, appearance: string): UrlFocus | null {
  if (!key) return null;
  if (key === "awaitingReceipt") return { key, label: AWAITING_RECEIPT_LABEL, filters: AWAITING_RECEIPT_FILTERS };
  if (key === "financed") return { key, label: "Financiados", filters: { queue: "in_yard", financed: true } };
  if (key === "last7") return { key, label: "Entradas nos últimos 7 dias", filters: lastSevenDaysFilters(today) };
  if (Object.hasOwn(PROCESS_INDICATOR_LABELS, key)) {
    const indicator = key as ProcessIndicatorKey;
    // A aparência C dá outro nome a dois cartões; o chip diz o mesmo nome do cartão que se vê.
    const renamed = appearance === "C" ? ({ reception: "Confirmar entrada", restricted: "Restrição a tratar" } as Partial<Record<ProcessIndicatorKey, string>>)[indicator] : undefined;
    return { key, label: renamed ?? PROCESS_INDICATOR_LABELS[indicator], filters: indicatorFilters(indicator, today) };
  }
  const [kind, value = ""] = key.split(":");
  if (kind === "nfse") {
    const filter = NFSE_LIST_FILTERS.find((item) => item === value);
    return filter ? { key, label: NFSE_FILTER_LABELS[filter], filters: { nfseSituation: filter } } : null;
  }
  if (kind === "band") {
    const band = YARD_AGE_BANDS.find((item) => item.key === value);
    return band ? { key, label: `${band.label} dias no pátio`, filters: ageBandFilters(band, today) } : null;
  }
  if (kind === "type") {
    const type = RESTRICTION_TYPE_OPTIONS.find((item) => item.value === value);
    return type ? { key, label: `Restrição: ${type.label}`, filters: { queue: "in_yard", restrictionType: type.value } } : null;
  }
  // O nome do pátio chega depois; o contêiner completa o rótulo.
  return kind === "yard" && UUID.test(value) ? { key, label: "Pátio", filters: { yardId: value } } : null;
}
