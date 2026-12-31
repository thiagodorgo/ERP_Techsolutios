import { apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";

// B-LEG-M04-07 (07b) — Recebidos e Pagos: `GET /financial-settlements?view=received|paid`. Uma linha por baixa que
// continua valendo (o que foi estornado não volta na lista). O servidor filtra, pagina e soma; a tela só converte centavos.

export type SettlementView = "received" | "paid";

export type SettlementFilters = {
  /** Datas civis do pagamento, inclusivas. */
  readonly from?: string;
  readonly to?: string;
  readonly accountId?: string;
  readonly paymentMethod?: string;
  readonly search?: string;
  readonly partyId?: string;
};

export type Settlement = {
  readonly entryId: string;
  readonly titleId: string;
  readonly occurredAt: string;
  readonly amount: number;
  readonly abatement: number;
  /** Diferença da conta que o sistema antigo quitou por valor menor. Não é abatimento, e a baixa não se estorna. */
  readonly legacyDifference: number;
  /** Essa diferença veio sem quem a registrou. */
  readonly authorMissing: boolean;
  readonly paymentMethod: string;
  readonly accountId: string;
  readonly partyName: string;
  readonly document: string | null;
};

export type SettlementPage = {
  readonly items: readonly Settlement[];
  /** Quantidade e soma do filtro inteiro, não só desta página. */
  readonly count: number;
  readonly total: number;
};

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : null);
const invalid = () => new Error("invalid_financial_settlements_response");

function cents(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw invalid();
  return value / 100;
}

function filled(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw invalid();
  return value;
}

function adaptSettlement(value: unknown): Settlement {
  const row = record(value);
  if (!row) throw invalid();
  return {
    entryId: filled(row.entryId),
    titleId: filled(row.titleId),
    occurredAt: filled(row.occurredAt),
    amount: cents(row.amountCents),
    abatement: cents(row.abatementCents ?? 0),
    legacyDifference: cents(row.legacyDifferenceCents ?? 0),
    authorMissing: row.authorMissing === true,
    paymentMethod: filled(row.paymentMethod),
    accountId: filled(row.accountId),
    partyName: filled(row.partyName),
    document: typeof row.document === "string" && row.document.trim() ? row.document : null,
  };
}

/** Resposta fora do contrato é erro: a tela não mostra soma nem linha incompleta como se fosse o total. */
export function adaptSettlementPage(response: unknown): SettlementPage {
  const body = record(response);
  const aggregate = record(body?.aggregate);
  if (!Array.isArray(body?.items) || !aggregate || typeof aggregate.count !== "number") throw invalid();
  return { items: body.items.map(adaptSettlement), count: aggregate.count, total: cents(aggregate.amountCents) };
}

export async function listSettlements(
  context: FinanceApiContext,
  view: SettlementView,
  filters: SettlementFilters,
  page: { readonly limit: number; readonly offset: number },
): Promise<SettlementPage> {
  const query = new URLSearchParams({ view, limit: String(page.limit), offset: String(page.offset) });
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.accountId) query.set("account_id", filters.accountId);
  if (filters.paymentMethod) query.set("payment_method", filters.paymentMethod);
  if (filters.search) query.set("search", filters.search);
  if (filters.partyId) query.set("party_id", filters.partyId);
  return adaptSettlementPage(await apiRequest<unknown>(`/financial-settlements?${query}`, context));
}
