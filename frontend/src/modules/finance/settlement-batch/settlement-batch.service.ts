import { ApiError, apiRequest } from "../../../services/api/client";
import { getCheque, listCheques } from "../cheques/cheques.service";
import type { Cheque } from "../cheques/cheques.types";
import { getFinancialEntry, listFinancialEntries } from "../entries/financial-entries.service";
import type { FinanceApiContext, FinancialEntry, FinancialEntryDirection } from "../entries/financial-entries.types";
import { financeErrorMessage } from "../entries/finance-errors";
import { getFinancialTitle } from "../titles/financial-titles.service";
import type { FinancialTitle } from "../titles/financial-titles.types";
import type { SettlementBatchBody, SettlementBatchResult } from "./settlement-batch.types";

const PATH = "/financial-title-settlement-batches";

type BatchSubmission =
  | { readonly outcome: "recorded"; readonly result: SettlementBatchResult }
  | { readonly outcome: "refused"; readonly error: ApiError }
  | { readonly outcome: "uncertain"; readonly error?: ApiError };

// Estas recusas dependem do corpo imutável ou ocorrem após a procura pelo pedido salvo.
const DEFINITIVE_REFUSALS: Readonly<Record<string, number>> = {
  account_inactive: 422,
  account_not_linked_to_yard: 422,
  cash_drawer_insufficient: 409,
  cash_session_required: 422,
  check_must_cover_title_alone: 422,
  check_shared_across_titles: 422,
  cheque_number_exists: 409,
  client_action_collision: 409,
  currency_mismatch: 422,
  direction_mismatch: 422,
  period_closed: 422,
  settlement_amount_mismatch: 422,
  settlement_batch_too_large: 422,
  title_already_paid: 422,
  title_cancelled: 422,
  title_has_pending_cheque: 422,
};

const isId = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isId);

/**
 * Gravado e identificado → libera a chave guardada e mostra o lote.
 * Recusa do primeiro envio → libera o rascunho após reler.
 * No reenvio, só uma recusa que esclareça o pedido anterior libera a chave.
 * Timeout, falha de rede/servidor e sucesso ilegível mantêm a chave para conferência.
 */
export async function submitSettlementBatch(context: FinanceApiContext, body: SettlementBatchBody, resending: boolean): Promise<BatchSubmission> {
  try {
    const response = await apiRequest<{ data?: Record<string, unknown> }>(PATH, { ...context, method: "POST", body });
    const data = response?.data;
    if (!isId(data?.id) || data.clientActionId !== body.client_action_id || data.yardId !== body.yard_id
      || !isIdList(data.entryIds) || !isIdList(data.chequeIds) || typeof data.replayed !== "boolean") {
      return { outcome: "uncertain" };
    }
    return { outcome: "recorded", result: { id: data.id, entryIds: data.entryIds, chequeIds: data.chequeIds, replayed: data.replayed } };
  } catch (error) {
    if (!(error instanceof ApiError)) return { outcome: "uncertain" };
    const definitive = error.reason && DEFINITIVE_REFUSALS[error.reason] === error.status;
    const firstAttemptRefusal = !resending && error.status >= 400 && error.status < 500 && error.status !== 408;
    return { outcome: definitive || firstAttemptRefusal ? "refused" : "uncertain", error };
  }
}

/** Leituras pontuais em blocos de 10, para não abrir cem pedidos de uma vez. */
async function inChunks<T>(list: readonly string[], read: (id: string) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  const pending = [...list];
  while (pending.length > 0) out.push(...(await Promise.all(pending.splice(0, 10).map(read))));
  return out;
}

/** A consulta é apenas indicativa. A baixa valida cada conta novamente sob a trava do servidor. */
export async function hasClosedCashAccount(
  context: FinanceApiContext, yardId: string, accountIds: readonly string[], signal: AbortSignal,
): Promise<boolean> {
  const sessions = await inChunks(accountIds, async (accountId) => {
    signal.throwIfAborted();
    const query = new URLSearchParams({ yard_id: yardId, account_id: accountId });
    const { data } = await apiRequest<{ data: { id: string } | null }>(
      "/financial-cash-sessions/current?" + query.toString(), { ...context, signal },
    );
    return data;
  });
  return sessions.some((session) => session === null);
}

/** Relê as parcelas no servidor. A que sumiu (404) sai da lista; qualquer outra falha sobe. */
export async function rereadTitles(context: FinanceApiContext, titleIds: readonly string[]): Promise<FinancialTitle[]> {
  const found = await inChunks(titleIds, (id) =>
    getFinancialTitle(context, id).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }),
  );
  return found.filter((title): title is FinancialTitle => title !== null);
}

const MAX_STATEMENT_PAGES = 10;

type StatementPage<T> = {
  readonly items: readonly T[];
  readonly pagination: { readonly offset: number; readonly limit: number; readonly total: number };
  readonly source: string;
};

async function readStatementPages<T extends { readonly id: string }>(readPage: (offset: number) => Promise<StatementPage<T>>) {
  const items = new Map<string, T>();
  let offset = 0;
  let total: number | undefined;
  for (let index = 0; index < MAX_STATEMENT_PAGES; index += 1) {
    const page = await readPage(offset);
    const { pagination } = page;
    if (page.source === "fallback" || pagination.offset !== offset || (total !== undefined && pagination.total !== total)) break;
    total = pagination.total;
    const next = offset + page.items.length;
    for (const item of page.items) items.set(item.id, item);
    if (items.size !== next || next > total) break;
    if (next === total) return { items: [...items.values()], total, complete: true };
    if (next === offset || page.items.length !== pagination.limit) break;
    offset = next;
  }
  return { items: [...items.values()], total: total ?? null, complete: false };
}

export async function readBatchHistory(context: FinanceApiContext & { readonly signal: AbortSignal }, canReadCheques: boolean) {
  // As rotas de lista não filtram por lote; a contrapartida é ligada por reversalOf.
  const [statement, cheques] = await Promise.all([
    readStatementPages((offset) => listFinancialEntries(context, {}, offset)),
    canReadCheques ? readStatementPages((offset) => listCheques(context, { offset })) : Promise.resolve(null),
  ]);
  return { statement, cheques };
}

export async function readBatchEntries(
  context: FinanceApiContext,
  entryIds: readonly string[],
  batchDirection: FinancialEntryDirection,
) {
  const entries = await inChunks(entryIds, (id) => getFinancialEntry(context, id));
  // O GET do original não informa o estorno. A contrapartida está no lado oposto do extrato.
  const direction = batchDirection === "in" ? "out" : "in";
  const reversals = entries.length > 0
    ? await readStatementPages((offset) => listFinancialEntries(context, { direction }, offset))
    : { items: [], complete: true };
  return { entries, reversals };
}

export function batchEntryStatus(
  statement: { readonly items: readonly FinancialEntry[]; readonly complete: boolean },
  reversedHere: ReadonlySet<string>,
  additionalReadsComplete = true,
) {
  const reversedIds = new Set(reversedHere);
  for (const entry of statement.items) {
    if (entry.active && entry.reversalOf) reversedIds.add(entry.reversalOf);
  }
  return (entryId: string): "reversed" | "unverified" | "recorded" => {
    if (reversedIds.has(entryId)) return "reversed";
    return statement.complete && additionalReadsComplete ? "recorded" : "unverified";
  };
}

export const readBatchCheques = (context: FinanceApiContext, chequeIds: readonly string[]): Promise<(Cheque | null)[]> =>
  inChunks(chequeIds, (id) => getCheque(context, id)
    .then((cheque) => cheque.id === id && cheque.active ? cheque : null)
    .catch(() => null));

const MESSAGES: Readonly<Record<string, string>> = {
  invalid_financial_category_reference: "O histórico escolhido está inativo ou indisponível. Escolha outro histórico.",
  cash_session_required: "O caixa deste pátio está fechado. Abra o caixa para receber em dinheiro, ou escolha outro meio.",
  account_not_linked_to_yard: "Uma das contas escolhidas não atende este pátio. Escolha uma conta ligada ao pátio.",
  settlement_amount_mismatch: "O valor informado não fecha com o saldo de uma das parcelas. Confira a distribuição.",
  client_action_collision: "Este envio já tinha sido registrado com outros dados. Confira as parcelas antes de registrar.",
  cheque_number_exists: "Já existe um cheque com este número nesta conta. Confira o número.",
  check_shared_across_titles: "O mesmo cheque foi usado em mais de uma parcela. Cada cheque quita uma parcela só.",
  check_must_cover_title_alone: "A parcela paga em cheque não pode ter outro meio de pagamento.",
  cheque_create_forbidden: "Seu perfil não registra cheques. Escolha outro meio de pagamento.",
  title_has_pending_cheque: "Uma das parcelas já tem um cheque aguardando compensação. Volte e desmarque essa parcela.",
  settlement_batch_too_large: "São mais de 100 pagamentos de uma vez. Divida em baixas menores.",
  cash_drawer_insufficient: "O dinheiro em caixa não cobre este pagamento.",
  already_reversed: "Este lançamento já foi estornado.",
  legacy_difference_immutable: "Esta conta foi quitada no sistema antigo. A baixa não pode ser estornada.",
};

export function batchErrorMessage(error: unknown): string {
  const reason = error instanceof ApiError ? error.reason : undefined;
  return (reason && MESSAGES[reason]) || financeErrorMessage(error);
}
