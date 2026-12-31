import { ApiError, apiRequest } from "../../services/api/client";
import { downloadReportFile, fetchScopes, periodRange, type ReportFile } from "../process-reports/process-reports.service";
import { adaptBillingReport, adaptBillingScopes } from "./billing-report.adapter";
import type { BillingDateBasis, BillingFilters, BillingGroup, BillingItem, BillingReport, BillingScopes, BillingSituation } from "./billing-report.types";

export const BILLING_API_PATH = "/reports/billing";
export const BILLING_PAGE_SIZE = 50;

export type BillingApiContext = NonNullable<Parameters<typeof apiRequest>[1]>;

/** Um construtor só: a lista e o arquivo mandam os mesmos filtros. */
function filterQuery(filters: BillingFilters): URLSearchParams {
  if (filters.serviceId) return serviceQuery(filters, filters.serviceId);
  if (filters.competence) return dailiesQuery(filters, filters.competence);
  const query = new URLSearchParams({ view: "vehicles", from: filters.from, to: filters.to, group_by: filters.groupBy, order_by: filters.orderBy });
  if (filters.situation) query.set("situation", filters.situation);
  if (filters.withAdjustment !== undefined) query.set("with_adjustment", String(filters.withAdjustment));
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  return query;
}

function serviceQuery({ from, to, yardId, branchId }: BillingFilters, serviceId: string): URLSearchParams {
  const query = new URLSearchParams({ view: "services", service_catalog_id: serviceId, from, to });
  if (yardId) query.set("yard_id", yardId);
  if (branchId) query.set("branch_id", branchId);
  return query;
}

function dailiesQuery({ yardId, branchId }: BillingFilters, competence: string): URLSearchParams {
  const query = new URLSearchParams({ view: "monthly_dailies", competence });
  if (yardId) query.set("yard_id", yardId);
  if (branchId) query.set("branch_id", branchId);
  return query;
}

/** "Diárias do mês": competência, pátio, filial e página. O período acompanha o mês, para o gráfico marcar a coluna certa. */
export function dailiesFiltersFromSearch(params: URLSearchParams, today: string): BillingFilters {
  const { yardId, branchId, limit, offset } = filtersFromSearch(params, today);
  const chosen = params.get("mes") ?? "";
  const competence = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(chosen) && chosen <= today.slice(0, 7) ? chosen : today.slice(0, 7);
  return { ...monthPeriod(competence, today), competence, yardId, branchId, limit, offset, groupBy: "vehicle", orderBy: "payment" };
}

export function searchForDailies(filters: BillingFilters, today: string): URLSearchParams {
  const params = new URLSearchParams({ visao: "diarias" });
  if (filters.competence && filters.competence !== today.slice(0, 7)) params.set("mes", filters.competence);
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.branchId) params.set("filial", filters.branchId);
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

/** Os filtros da visão "Serviços por veículo" tirados do endereço: período, pátio, filial, página e o serviço. */
export function serviceFiltersFromSearch(params: URLSearchParams, today: string): BillingFilters {
  const { from, to, yardId, branchId, limit, offset } = filtersFromSearch(params, today);
  const serviceId = params.get("servico");
  return { from, to, yardId, branchId, limit, offset, groupBy: "vehicle", orderBy: "payment", ...(serviceId && UUID.test(serviceId) ? { serviceId } : {}) };
}

export function searchForServices(filters: BillingFilters, today: string): URLSearchParams {
  const params = searchFromFilters({ ...filters, groupBy: "vehicle", orderBy: "payment", situation: undefined, withAdjustment: undefined }, today);
  params.set("visao", "servicos");
  if (filters.serviceId) params.set("servico", filters.serviceId);
  return params;
}

export const SERVICE_PAGE_SIZE = 200;

export type BillingServiceOption = { readonly id: string; readonly name: string; readonly amount: string; readonly currency: string | null };

/**
 * Os serviços do cadastro cobrados no período, pela mesma rota e com o mesmo acesso do Faturamento (visão por item cobrado).
 * Não usa o cadastro de serviços: ele exige outra permissão, que nem todo perfil que lê o faturamento tem.
 */
export async function fetchBillingServices(filters: BillingFilters, context?: BillingApiContext): Promise<readonly BillingServiceOption[]> {
  const base: BillingFilters = { from: filters.from, to: filters.to, yardId: filters.yardId, branchId: filters.branchId, groupBy: "item", orderBy: "payment", limit: SERVICE_PAGE_SIZE, offset: 0 };
  const options: BillingServiceOption[] = [];
  for (let offset = 0; ; offset += SERVICE_PAGE_SIZE) {
    const page = await fetchBillingReport({ ...base, offset }, context);
    for (const item of page.items) {
      if (item.serviceCatalogId) options.push({ id: item.serviceCatalogId, name: item.description ?? "Sem descrição", amount: item.amount, currency: page.currency });
    }
    if (page.items.length === 0 || offset + page.items.length >= page.total) return options;
  }
}

/** Todas as linhas do recorte, página a página: o papel leva o mesmo conjunto da tela. */
export async function fetchAllBillingItems(filters: BillingFilters, context?: BillingApiContext): Promise<readonly BillingItem[]> {
  return (await fetchBillingPrintReport(filters, context)).items;
}

export async function fetchBillingPrintReport(filters: BillingFilters, context?: BillingApiContext): Promise<BillingReport> {
  const items = new Map<string, BillingItem>();
  let first: BillingReport | undefined;
  for (let offset = 0; ; offset += SERVICE_PAGE_SIZE) {
    const page = await fetchBillingReport({ ...filters, limit: SERVICE_PAGE_SIZE, offset }, context);
    first ??= page;
    const expectedPageSize = Math.min(SERVICE_PAGE_SIZE, first.total - offset);
    if (page.offset !== offset || page.limit !== SERVICE_PAGE_SIZE || page.total !== first.total ||
        page.currency !== first.currency || page.totals.total !== first.totals.total || page.totals.days !== first.totals.days ||
        page.totals.processCount !== first.totals.processCount || page.pendingReviewCount !== first.pendingReviewCount ||
        expectedPageSize <= 0 || page.items.length !== expectedPageSize) {
      throw new Error("Conjunto de impressão incompleto ou alterado.");
    }
    for (const item of page.items) {
      if (items.has(item.key)) throw new Error("Conjunto de impressão incompleto ou alterado.");
      items.set(item.key, item);
    }
    if (items.size === first.total) return { ...first, items: [...items.values()] };
  }
}

export function buildBillingPath(filters: BillingFilters): string {
  const query = filterQuery(filters);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `${BILLING_API_PATH}?${query.toString()}`;
}

export function buildBillingExportPath(filters: BillingFilters, format: "csv" | "xlsx"): string {
  const query = filterQuery(filters);
  query.set("format", format);
  return `${BILLING_API_PATH}/export?${query.toString()}`;
}

export async function fetchBillingReport(filters: BillingFilters, context?: BillingApiContext): Promise<BillingReport> {
  return adaptBillingReport(await apiRequest<unknown>(buildBillingPath(filters), context));
}

/** Sem a lista de pátios e filiais, esses dois filtros não aparecem; a tela segue. */
export async function fetchBillingScopes(): Promise<BillingScopes> {
  try { return adaptBillingScopes(await fetchScopes()); } catch { return { yards: [], branches: [] }; }
}

export function downloadBilling(filters: BillingFilters, format: "csv" | "xlsx", wait?: (ms: number) => Promise<void>): Promise<ReportFile> {
  return downloadReportFile(buildBillingExportPath(filters, format), (jobId) => `${BILLING_API_PATH}/exports/${encodeURIComponent(jobId)}`, `faturamento.${format}`, wait);
}

/**
 * O recorte dos indicadores: TODOS os filtros, para o cartão dizer o mesmo valor da lista e do arquivo. Só o agrupamento e a
 * página ficam de fora, porque os totais do servidor não dependem deles.
 */
export function summaryFilters(filters: BillingFilters): BillingFilters {
  return { ...filters, groupBy: "vehicle", limit: 1, offset: 0 };
}

/**
 * Consulta do gráfico: o servidor devolve os 12 meses que terminam em `to`. O gráfico fica parado nos 12 meses até hoje
 * enquanto o período escolhido couber neles; senão, clicar num mês mudaria todas as colunas.
 */
export function chartFilters(filters: BillingFilters, today: string): BillingFilters {
  const summary = summaryFilters(filters);
  const anchor = chartAnchor(filters.to, today);
  return summary.to === anchor ? summary : { ...summary, from: anchor, to: anchor };
}

function chartAnchor(to: string, today: string): string {
  if (to > today) return to;
  return to >= `${shiftMonth(today.slice(0, 7), -11)}-01` ? today : monthEnd(to.slice(0, 7));
}

/** Período do mês clicado; o mês corrente vai até hoje. */
export function monthPeriod(competence: string, today: string): { readonly from: string; readonly to: string } {
  return { from: `${competence}-01`, to: competence === today.slice(0, 7) ? today : monthEnd(competence) };
}

export function defaultPeriod(today: string): { readonly from: string; readonly to: string } { return periodRange("month", today); }

/** O dia civil da operação, o mesmo fuso em que o servidor fecha o período. */
/** O servidor recusa somar o que não fecha; a tela diz o que fazer, sem código nem termo técnico. */
export function refusalMessageFor(cause: unknown): string | null {
  if (!(cause instanceof ApiError)) return null;
  if (cause.reason === "mixed_currency") return "Os valores deste período estão em mais de uma moeda e não podem ser somados. Escolha um pátio ou um período menor.";
  if (cause.reason === "billing_allocation_mismatch") return "Há um recebimento cujo valor não bate com os itens dele. O relatório não soma valores que não fecham: confira os recebimentos do período.";
  if (cause.reason === "scope_not_found") return "O pátio ou a filial escolhida não está no seu acesso. Tire esse filtro para continuar.";
  return null;
}

export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function shiftMonth(competence: string, months: number): string {
  const date = new Date(`${competence}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 7);
}
function monthEnd(competence: string): string {
  const date = new Date(`${shiftMonth(competence, 1)}-01T00:00:00Z`);
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

// Os filtros vivem no endereço, com nomes de quem usa: voltar do processo encontra a lista como estava.
const GROUPS: Readonly<Record<string, BillingGroup>> = { veiculo: "vehicle", item: "item", patio: "yard", filial: "branch" };
const BASES: Readonly<Record<string, BillingDateBasis>> = { pagamento: "payment", saida: "exit", entrada: "entry" };
const SITUATIONS: Readonly<Record<string, BillingSituation>> = { quitados: "settled", liberados: "released", leiloados: "auctioned", no_patio: "in_custody" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Valor que o servidor recusaria não entra. */
export function filtersFromSearch(params: URLSearchParams, today: string): BillingFilters {
  const pick = <T,>(name: string, values: Readonly<Record<string, T>>) => { const value = params.get(name); return value !== null && Object.hasOwn(values, value) ? values[value] : undefined; };
  const uuid = (name: string) => { const value = params.get(name); return value !== null && UUID.test(value) ? value : undefined; };
  const from = params.get("de");
  const to = params.get("ate");
  const period = isCivilDate(from) && isCivilDate(to) && from <= to ? { from, to } : defaultPeriod(today);
  const page = Number(/^\d{1,5}$/.test(params.get("pagina") ?? "") ? params.get("pagina") : 1);
  return {
    ...period,
    groupBy: pick("ver", GROUPS) ?? "vehicle",
    orderBy: pick("data", BASES) ?? "payment",
    situation: pick("situacao", SITUATIONS),
    withAdjustment: pick("ajuste", { sim: true, nao: false }),
    yardId: uuid("patio"),
    branchId: uuid("filial"),
    limit: BILLING_PAGE_SIZE,
    offset: (Math.min(Math.max(page, 1), 20_000) - 1) * BILLING_PAGE_SIZE,
  };
}

export function searchFromFilters(filters: BillingFilters, today: string): URLSearchParams {
  const params = new URLSearchParams();
  const put = <T,>(name: string, values: Readonly<Record<string, T>>, value: T | undefined) => { const key = Object.keys(values).find((item) => values[item] === value); if (key) params.set(name, key); };
  const standard = defaultPeriod(today);
  if (filters.from !== standard.from || filters.to !== standard.to) { params.set("de", filters.from); params.set("ate", filters.to); }
  if (filters.groupBy !== "vehicle") put("ver", GROUPS, filters.groupBy);
  if (filters.orderBy !== "payment") put("data", BASES, filters.orderBy);
  put("situacao", SITUATIONS, filters.situation);
  if (filters.withAdjustment !== undefined) params.set("ajuste", filters.withAdjustment ? "sim" : "nao");
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.branchId) params.set("filial", filters.branchId);
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}

function isCivilDate(value: string | null): value is string {
  if (value === null || !/^[12]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
