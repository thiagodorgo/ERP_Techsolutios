import { apiRequest } from "../../services/api/client";
import { fetchScopes } from "../process-reports/process-reports.service";
import { adaptStockReport, adaptYardOptions } from "./stock-custody.adapter";
import type { StockFilters, StockItem, StockOption, StockOrder, StockReport } from "./stock-custody.types";

export const STOCK_API_PATH = "/reports/stock";
export const STOCK_PAGE_SIZE = 50;
export const STOCK_PRINT_PAGE = 200;
export const STOCK_PRINT_MAX = 2000;

export type StockApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

export function buildStockReportPath(filters: StockFilters): string {
  const query = new URLSearchParams();
  query.set("recorte", filters.recorte);
  if (filters.daysMin !== undefined) query.set("days_min", String(filters.daysMin));
  if (filters.daysMax !== undefined) query.set("days_max", String(filters.daysMax));
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.vehicleTypeId) query.set("vehicle_type_id", filters.vehicleTypeId);
  const plate = normalizePlate(filters.plate);
  if (plate) query.set("plate", plate);
  if (filters.order) query.set("order", filters.order);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `${STOCK_API_PATH}?${query.toString()}`;
}

/** O servidor busca por letras e números, até 10; o resto (traço, espaço) sai antes de ir. */
export function normalizePlate(value: string | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
}

export async function fetchStockReport(filters: StockFilters, context?: StockApiContext): Promise<StockReport> {
  return adaptStockReport(await apiRequest<unknown>(buildStockReportPath(filters), context));
}

/**
 * Consulta dos indicadores, do gráfico e do maior saldo: o estoque inteiro do pátio, tipo e placa escolhidos, sem a faixa
 * de dias. Assim escolher "90+ dias" filtra a lista e não zera as outras faixas. Uma linha, a de maior saldo.
 */
export function summaryFilters(filters: StockFilters): StockFilters {
  return { recorte: "estoque", yardId: filters.yardId, vehicleTypeId: filters.vehicleTypeId, plate: filters.plate, order: "integral_due_desc", limit: 1, offset: 0 };
}

/** Sem a lista de pátios, o filtro de pátio não aparece; a tela segue. */
export async function fetchYardOptions(): Promise<readonly StockOption[]> {
  try { return adaptYardOptions(await fetchScopes()); } catch { return []; }
}

const ORDERS: readonly StockOrder[] = ["entered_asc", "entered_desc", "days_asc", "days_desc", "plate_asc", "plate_desc", "integral_due_asc", "integral_due_desc"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_ORDER: StockOrder = "days_desc";

/** Os filtros vivem no endereço: voltar do processo encontra a lista como estava. Valor que o servidor recusaria não entra. */
export function filtersFromSearch(params: URLSearchParams): StockFilters {
  const day = (name: string) => { const value = params.get(name); return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined; };
  const uuid = (name: string) => { const value = params.get(name); return value !== null && UUID.test(value) ? value : undefined; };
  const daysMin = day("de");
  const daysMax = day("ate");
  const inverted = daysMin !== undefined && daysMax !== undefined && daysMin > daysMax;
  const page = Math.min(Math.max(day("pagina") ?? 1, 1), 20_000);
  return {
    recorte: params.get("recorte") === "fora" ? "fora_do_estoque" : "estoque",
    daysMin: inverted ? undefined : daysMin,
    daysMax: inverted ? undefined : daysMax,
    yardId: uuid("patio"),
    vehicleTypeId: uuid("tipo"),
    plate: normalizePlate(params.get("placa") ?? "") || undefined,
    order: ORDERS.find((item) => item === params.get("ordem")) ?? DEFAULT_ORDER,
    limit: STOCK_PAGE_SIZE,
    offset: (page - 1) * STOCK_PAGE_SIZE,
  };
}

export function searchFromFilters(filters: StockFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.recorte === "fora_do_estoque") params.set("recorte", "fora");
  if (filters.daysMin !== undefined) params.set("de", String(filters.daysMin));
  if (filters.daysMax !== undefined) params.set("ate", String(filters.daysMax));
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.vehicleTypeId) params.set("tipo", filters.vehicleTypeId);
  if (filters.plate) params.set("placa", filters.plate);
  if (filters.order && filters.order !== DEFAULT_ORDER) params.set("ordem", filters.order);
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

/** `filters` são os da hora do pedido: a folha não leva o nome de um filtro trocado enquanto as páginas chegavam. */
export type StockPrintData = { readonly filters: StockFilters; readonly report: StockReport; readonly rows: readonly StockItem[] };

/**
 * Impressão do conjunto filtrado inteiro, em páginas de 200. O total impresso é o do servidor; se o conjunto mudar no meio
 * da busca, a impressão para e pede para tentar de novo (papel com linha que não fecha com o total não sai).
 */
export async function collectStockForPrint(filters: StockFilters, load: (page: StockFilters) => Promise<StockReport>): Promise<StockPrintData> {
  const first = await load({ ...filters, limit: STOCK_PRINT_PAGE, offset: 0 });
  const rows: StockItem[] = [...first.items];
  let last = first;
  while (last.items.length === STOCK_PRINT_PAGE && rows.length < STOCK_PRINT_MAX) {
    last = await load({ ...filters, limit: STOCK_PRINT_PAGE, offset: rows.length });
    if (last.total !== first.total || last.totalIntegral !== first.totalIntegral || last.totalCapped !== first.totalCapped) throw new StockChangedError();
    rows.push(...last.items);
  }
  // Fora do estoque o total vem zerado. Ao atingir o teto, uma linha a mais distingue seleção completa de truncada.
  if (filters.recorte === "fora_do_estoque" && rows.length === STOCK_PRINT_MAX) {
    const next = await load({ ...filters, limit: 1, offset: rows.length });
    if (next.items.length > 0) throw new StockPrintLimitError();
  }
  if (filters.recorte === "estoque" && rows.length !== first.total) throw new StockChangedError();
  return { filters, report: first, rows };
}

export class StockPrintLimitError extends Error {
  constructor() {
    super(`O recorte excede o limite de linhas para impressão (${STOCK_PRINT_MAX.toLocaleString("pt-BR")}). Refine os filtros.`);
  }
}

export class StockChangedError extends Error {
  constructor() { super("O estoque mudou durante a impressão. Tente de novo."); }
}
