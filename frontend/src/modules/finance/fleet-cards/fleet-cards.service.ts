import { ApiError, apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";
import { financeErrorMessage } from "../entries/finance-errors";
import { adaptFinancialTitlesResponse } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";

// B-FROTA-INTERLIGADA F3 — cartões da frota e suas faturas. Os valores chegam somados do servidor, em centavos. O número do
// cartão não existe em lugar nenhum: só o apelido e até 4 dígitos finais.

export type FleetCard = {
  readonly id: string;
  readonly label: string;
  readonly operatorName: string;
  readonly lastDigits: string | null;
  readonly closingDay: number;
  readonly dueDay: number;
  readonly isActive: boolean;
};

export type FleetCardInput = {
  readonly label: string;
  readonly operator_name: string;
  readonly last_digits: string | null;
  readonly closing_day: number;
  readonly due_day: number;
};

export type FleetCardInvoiceStatus = "open" | "overdue" | "paid";

export type FleetCardInvoice = {
  readonly fleetCardId: string;
  readonly cardLabel: string;
  readonly operatorName: string;
  readonly lastDigits: string | null;
  readonly dueDate: string;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly purchases: number;
  readonly totalCents: number;
  readonly openCents: number;
  readonly status: FleetCardInvoiceStatus;
};

export type FleetCardInvoicePage = {
  readonly items: readonly FleetCardInvoice[];
  readonly summary: Readonly<Record<FleetCardInvoiceStatus, { readonly invoices: number; readonly cents: number }>>;
  readonly pagination: { readonly limit: number; readonly offset: number; readonly total: number };
};

/** O cartão como aparece no abastecimento, já com o vencimento da fatura em que a compra cai. */
export type FleetCardOption = Pick<FleetCard, "id" | "label" | "operatorName" | "lastDigits" | "isActive"> & { readonly dueDate: string };

export const fleetCardName = (card: { readonly label: string; readonly lastDigits: string | null }): string =>
  card.lastDigits ? `${card.label} · final ${card.lastDigits}` : card.label;

/** Com o ano: a lista junta faturas de anos diferentes. */
export const formatInvoiceDay = (day: string): string => day.slice(0, 10).split("-").reverse().join("/");

export function listFleetCards(context: FinanceApiContext): Promise<{ readonly items: readonly FleetCard[]; readonly canManage: boolean }> {
  return apiRequest("/fleet-cards", context);
}

export async function listFleetCardOptions(context: FinanceApiContext, fueledAt: string, keepCardId?: string): Promise<readonly FleetCardOption[]> {
  const query = new URLSearchParams({ fueled_at: fueledAt });
  if (keepCardId) query.set("fleet_card_id", keepCardId);
  return (await apiRequest<{ readonly items: readonly FleetCardOption[] }>(`/fleet-cards/options?${query}`, context)).items;
}

export async function saveFleetCard(context: FinanceApiContext, id: string | null, input: Partial<FleetCardInput> & { readonly is_active?: boolean }): Promise<FleetCard> {
  type Saved = { readonly data: FleetCard };
  const response = id
    ? await apiRequest<Saved>(`/fleet-cards/${encodeURIComponent(id)}`, { ...context, method: "PATCH", body: input })
    : await apiRequest<Saved>("/fleet-cards", { ...context, method: "POST", body: input });
  return response.data;
}

export function listFleetCardInvoices(
  context: FinanceApiContext,
  filters: { readonly fleetCardId?: string; readonly status?: FleetCardInvoiceStatus; readonly limit: number; readonly offset: number },
): Promise<FleetCardInvoicePage> {
  const query = new URLSearchParams({ limit: String(filters.limit), offset: String(filters.offset) });
  if (filters.fleetCardId) query.set("fleet_card_id", filters.fleetCardId);
  if (filters.status) query.set("status", filters.status);
  return apiRequest(`/fleet-cards/invoices?${query}`, context);
}

const TITLES_PAGE = 100;

/** Todas as contas da fatura, no formato que a baixa agrupada recebe. */
export async function listInvoiceTitles(context: FinanceApiContext, invoice: FleetCardInvoice): Promise<readonly FinancialTitle[]> {
  const titles: FinancialTitle[] = [];
  for (;;) {
    const query = new URLSearchParams({ fleet_card_id: invoice.fleetCardId, due_date: invoice.dueDate, limit: String(TITLES_PAGE), offset: String(titles.length) });
    if (invoice.yardId) query.set("yard_id", invoice.yardId);
    const page = adaptFinancialTitlesResponse(await apiRequest<unknown>(`/fleet-cards/invoices/titles?${query}`, context), "api");
    titles.push(...page.items);
    if (page.items.length === 0 || titles.length >= page.pagination.total) return titles;
  }
}

const REASONS: Readonly<Record<string, string>> = {
  duplicate_fleet_card: "Já existe um cartão com este apelido.",
  required_field: "Preencha este campo.",
  card_number_forbidden: "Não informe o número do cartão. Guarde só um apelido e até 4 dígitos finais.",
  invalid_last_digits: "Informe de 1 a 4 dígitos finais.",
  organization_scope_required: "Só quem vê a empresa inteira cadastra cartão da frota.",
  not_found: "Este cartão não foi encontrado. Atualize a lista.",
};

export function fleetCardError(error: unknown): { readonly message: string; readonly field?: string } {
  const reason = error instanceof ApiError ? error.reason : undefined;
  const message = reason ? REASONS[reason] : undefined;
  return message ? { message, field: (error as ApiError).field } : { message: financeErrorMessage(error) };
}
