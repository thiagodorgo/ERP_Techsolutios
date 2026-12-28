import { apiData } from "../../../services/api/client";
import { PROCESS_REPORT_API } from "../../process-reports/process-reports.service";
import type { FinancialAccountsApiContext } from "../accounts/financial-accounts.types";

// B-LEG-M04-07 (07f) — fluxo de caixa projetado (`PROJECTION_API_PATH` e `…/items`). Todo
// valor chega somado do servidor, em texto decimal; aqui só se confere a forma. Resposta fora dela é erro, nunca zero.

export const PROJECTION_API_PATH = "/reports/cash-flow-projection";
export const PROJECTED_CASH_FLOW_PERMISSIONS = ["reports:read", "reports:money:read"] as const;
export const PROJECTION_ITEMS_PAGE = 20;

export type ProjectionFilters = { readonly from: string; readonly to: string; readonly yardId?: string };
type Flow = { readonly confirmedIn: number; readonly confirmedOut: number; readonly forecastIn: number; readonly forecastOut: number };
export type ProjectionDay = Flow & { readonly date: string; readonly projectedBalance: number | null };
export type Projection = {
  readonly consolidated: boolean;
  readonly openingBalance: number | null;
  readonly totals: Flow;
  readonly overdue: { readonly receivable: number; readonly payable: number; readonly count: number };
  readonly days: readonly ProjectionDay[];
};
export type ProjectionItem = {
  readonly id: string;
  readonly source: "title" | "entry";
  readonly direction: "in" | "out";
  readonly amount: number;
  readonly description: string | null;
  readonly partyName: string | null;
};
export type ProjectionItems = { readonly items: readonly ProjectionItem[]; readonly total: number };
export type YardOption = { readonly id: string; readonly label: string };

type Raw = Record<string, unknown>;
const invalid = (): never => {
  throw new Error("invalid_projection_response");
};
const raw = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : invalid());
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : invalid());
const str = (value: unknown): string => (typeof value === "string" && value !== "" ? value : invalid());
const optional = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : invalid());
const money = (value: unknown): number => (typeof value === "string" && /^-?\d+(?:\.\d{1,2})?$/.test(value) ? Number(value) : invalid());
const balance = (value: unknown): number | null => (value === null ? null : money(value));
const oneOf = <T extends string>(value: unknown, options: readonly T[]): T => options.find((option) => option === value) ?? invalid();

const flow = (value: Raw): Flow => ({
  confirmedIn: money(value.confirmedIn),
  confirmedOut: money(value.confirmedOut),
  forecastIn: money(value.forecastIn),
  forecastOut: money(value.forecastOut),
});

function query(filters: ProjectionFilters): URLSearchParams {
  const params = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.yardId) params.set("yard_id", filters.yardId);
  return params;
}

export async function getProjection(context: FinancialAccountsApiContext, filters: ProjectionFilters): Promise<Projection> {
  const data = raw(await apiData<unknown>(`${PROJECTION_API_PATH}?${query(filters)}`, context));
  if (typeof data.consolidated !== "boolean") invalid();
  const overdue = raw(data.overdueOpen);
  return {
    consolidated: data.consolidated as boolean,
    openingBalance: balance(data.openingConfirmedBalance),
    totals: flow(raw(data.totals)),
    overdue: { receivable: money(overdue.receivable), payable: money(overdue.payable), count: count(overdue.count) },
    days: list(data.days).map((item) => {
      const day = raw(item);
      return { date: str(day.date), ...flow(day), projectedBalance: balance(day.projectedBalance) };
    }),
  };
}

/** O que compõe um dia: títulos a vencer e, no dia de hoje, os lançamentos já feitos. */
export async function listProjectionItems(context: FinancialAccountsApiContext, filters: ProjectionFilters, offset: number): Promise<ProjectionItems> {
  const params = query(filters);
  params.set("limit", String(PROJECTION_ITEMS_PAGE));
  params.set("offset", String(offset));
  const data = raw(await apiData<unknown>(`${PROJECTION_API_PATH}/items?${params}`, context));
  return {
    total: count(data.total),
    items: list(data.items).map((value) => {
      const item = raw(value);
      return {
        id: str(item.sourceId),
        source: oneOf(item.source, ["title", "entry"] as const),
        direction: oneOf(item.direction, ["in", "out"] as const),
        amount: money(item.amount),
        description: optional(item.description),
        partyName: optional(item.partyName),
      };
    }),
  };
}

export async function listProjectionYards(context: FinancialAccountsApiContext): Promise<readonly YardOption[]> {
  return list(raw(await apiData<unknown>(PROCESS_REPORT_API.scopes, context)).yards).map((value) => ({ id: str(raw(value).id), label: str(raw(value).label) }));
}
