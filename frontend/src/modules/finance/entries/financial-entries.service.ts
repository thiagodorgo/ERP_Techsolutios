import { readAllApiPages } from "../../../services/api/read-all-api-pages";
import { isMockMode } from "../../../config/env";
import { saoPauloDay, saoPauloDayBoundary } from "../../../lib/sao-paulo-day";
import { ApiError, apiRequest } from "../../../services/api/client";
import {
  adaptEntriesAggregate,
  adaptFinancialEntriesResponse,
  adaptFinancialEntryResponse,
  adaptReconciliationPolicy,
  adaptTitleCheques,
  adaptUnlinkResult,
} from "./financial-entries.adapter";
import type {
  CreateFinancialEntryPayload,
  CreateFinancialEntryResult,
  EntriesAggregate,
  EntriesAggregateQuery,
  FinanceApiContext,
  FinancialEntriesData,
  FinancialEntriesFilters,
  FinancialEntry,
  ReconcilePayload,
  ReconciliationPolicy,
  TitleCheque,
  UnlinkResult,
} from "./financial-entries.types";

// B-SAN3-12b — serviço dos lançamentos (rotas do 12a, §4.1–4.6 do plano). Leitura de LISTA cai em `fallback` com motivo
// (a tela mostra erro, nunca extrato vazio — F9); leitura pontual e ESCRITA propagam o erro (o formulário precisa do
// status/razão para falar e para decidir reler). Todo filtro vai ao SERVIDOR; o front não filtra dinheiro nem soma.

export const ENTRIES_PAGE_LIMIT = 100;

export async function listPostingYards(context: FinanceApiContext, accountId: string) {
  const response = await apiRequest<{ data: { id: string; name: string }[] }>(
    `/financial-accounts/${encodeURIComponent(accountId)}/posting-yards`, context,
  );
  if (!Array.isArray(response.data) || !response.data.every((yard) =>
    typeof yard?.id === "string" && typeof yard.name === "string")) {
    throw new Error("invalid_posting_yards_response");
  }
  return response.data;
}

function filterQuery(filters: FinancialEntriesFilters, params: URLSearchParams): void {
  if (filters.accountId) params.set("account_id", filters.accountId);
  if (filters.direction) params.set("direction", filters.direction);
  if (filters.paymentMethod) params.set("payment_method", filters.paymentMethod);
  if (typeof filters.reconciled === "boolean") params.set("reconciled", String(filters.reconciled));
  if (filters.divergenceType) params.set("divergence_type", filters.divergenceType);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
}

export function entriesListPath(filters: FinancialEntriesFilters, offset = 0): string {
  const params = new URLSearchParams();
  // A lista compara instantes. O agregado recebe as datas civis diretamente.
  filterQuery({ ...filters, from: saoPauloDayBoundary(filters.from, "start"), to: saoPauloDayBoundary(filters.to, "end") }, params);
  params.set("limit", String(ENTRIES_PAGE_LIMIT));
  if (offset > 0) params.set("offset", String(offset));
  return `/financial-entries?${params}`;
}

export async function listFinancialEntries(context: FinanceApiContext, filters: FinancialEntriesFilters, offset = 0, allPages = false): Promise<FinancialEntriesData> {
  if (isMockMode()) return { items: [], pagination: { limit: 0, offset: 0, total: 0 }, source: "mock" };
  try {
    return adaptFinancialEntriesResponse(await (allPages ? readAllApiPages<unknown> : apiRequest<unknown>)(entriesListPath(filters, offset), context), "api");
  } catch {
    return { items: [], pagination: { limit: 0, offset: 0, total: 0 }, source: "fallback", fallbackReason: "Não foi possível consultar o extrato." };
  }
}

export async function createFinancialEntry(
  context: FinanceApiContext,
  payload: CreateFinancialEntryPayload,
): Promise<CreateFinancialEntryResult> {
  const raw = await apiRequest<unknown>("/financial-entries", { ...context, method: "POST", body: payload });
  const entry = adaptFinancialEntryResponse(raw);
  if (!entry) throw new Error("invalid_financial_entry_response");
  // B-GRV-AVULSO-REENVIO — o servidor devolve 200 com `replayed: true` no TOPO do corpo quando a chave de envio
  // já existia: nada foi gravado duas vezes. O adaptador não muda; a marca é lida da resposta crua.
  const replayed = typeof raw === "object" && raw !== null && (raw as { replayed?: unknown }).replayed === true;
  return { entry, replayed };
}

export async function getFinancialEntry(context: FinanceApiContext, entryId: string): Promise<FinancialEntry> {
  const entry = adaptFinancialEntryResponse(await apiRequest<unknown>(`/financial-entries/${encodeURIComponent(entryId)}`, context));
  if (!entry) throw new Error("invalid_financial_entry_response");
  return entry;
}

type StatementEntries = FinancialEntriesData & {
  readonly focus?: { readonly id: string; readonly status: "found" | "missing" | "failed" };
};

export async function listStatementEntries(
  context: FinanceApiContext,
  filters: FinancialEntriesFilters,
  focusId: string | null,
): Promise<StatementEntries> {
  const data = await listFinancialEntries(context, filters, 0, true);
  if (!focusId || data.source !== "api") return data;

  const matchesStatement = (entry: FinancialEntry) =>
    entry.id === focusId && entry.active && entry.accountId === filters.accountId && saoPauloDay(entry.occurredAt) === filters.from;
  try {
    const focused = data.items.find(matchesStatement) ?? await getFinancialEntry(context, focusId);
    if (!matchesStatement(focused)) return { ...data, focus: { id: focusId, status: "missing" } };
    return {
      ...data,
      items: [focused, ...data.items.filter((entry) => entry.id !== focusId)],
      focus: { id: focusId, status: "found" },
    };
  } catch (error) {
    const status = error instanceof ApiError && error.status === 404 ? "missing" : "failed";
    return { ...data, focus: { id: focusId, status } };
  }
}

export async function reconcileFinancialEntry(context: FinanceApiContext, entryId: string, payload: ReconcilePayload): Promise<FinancialEntry> {
  const entry = adaptFinancialEntryResponse(
    await apiRequest<unknown>(`/financial-entries/${encodeURIComponent(entryId)}/reconcile`, { ...context, method: "PATCH", body: payload }),
  );
  if (!entry) throw new Error("invalid_financial_entry_response");
  return entry;
}

/** Política para O ATOR (calculada no servidor). Falha → sem privilégio (fail-closed). */
export async function getReconciliationPolicy(context: FinanceApiContext): Promise<ReconciliationPolicy> {
  if (isMockMode()) return { canUnreconcile: false, delegatedToFinance: false };
  try {
    return adaptReconciliationPolicy(await apiRequest<unknown>("/financial-entries/reconciliation-policy", context));
  } catch {
    return { canUnreconcile: false, delegatedToFinance: false };
  }
}

/** Agregado somado no SERVIDOR. Falha ou forma inválida → null (a tela não renderiza o número — F19). */
export async function getEntriesAggregate(context: FinanceApiContext, query: EntriesAggregateQuery): Promise<EntriesAggregate | null> {
  if (isMockMode()) return null;
  const params = new URLSearchParams({ group_by: query.groupBy });
  filterQuery(query, params);
  try {
    return adaptEntriesAggregate(await apiRequest<unknown>(`/financial-entries/aggregate?${params}`, context));
  } catch {
    return null;
  }
}

/** Cheques PENDENTES vinculados ao título (GET /cheques?title_id=, do #456). */
export async function listPendingChequesForTitle(context: FinanceApiContext, titleId: string): Promise<TitleCheque[]> {
  return adaptTitleCheques(await apiRequest<unknown>(`/cheques?title_id=${encodeURIComponent(titleId)}`, context));
}

/** Troca da vinculação (§4.3): privilégio alto + justificativa; o servidor audita como Crítica. */
export async function unlinkChequeFromTitle(context: FinanceApiContext, chequeId: string, justification: string): Promise<UnlinkResult> {
  const result = adaptUnlinkResult(
    await apiRequest<unknown>(`/cheques/${encodeURIComponent(chequeId)}/unlink-title`, { ...context, method: "POST", body: { justification } }),
  );
  if (!result) throw new Error("invalid_cheque_response");
  return result;
}

/**
 * Cancelar o cheque já desvinculado (E2/R5; R-res-3 do plano): POST /cheques/:id/cancel, SEM corpo, sob `cheques:update`.
 * É a defesa contra o mesmo dinheiro entrar duas vezes (cheque que sobra registrado depois de receber por outro meio).
 * Erros (422 `cheque_linked_unlink_first`/`invalid_transition`/`cheque_not_editable`, 409 `transition_conflict`) propagam.
 */
export async function cancelCheque(context: FinanceApiContext, chequeId: string): Promise<void> {
  await apiRequest<unknown>(`/cheques/${encodeURIComponent(chequeId)}/cancel`, { ...context, method: "POST" });
}

// B-J4-FINANCEIRO-DIA — estorno (POST /financial-entries/:id/reverse): devolve a contrapartida criada pelo servidor.
// O servidor recusa conciliado (422 entry_reconciled), par já estornado (422 reversal_pair_immutable), cheque (422
// cheque_entry_immutable), 2º estorno (409 already_reversed) e período fechado (422 period_closed); tudo propaga.
// `reason` é obrigatório na conta desativada (422 undo_reason_required); fica escrito no contra-lançamento.
export async function reverseFinancialEntry(context: FinanceApiContext, entryId: string, reason?: string): Promise<FinancialEntry> {
  const entry = adaptFinancialEntryResponse(
    await apiRequest<unknown>(`/financial-entries/${encodeURIComponent(entryId)}/reverse`, { ...context, method: "POST", ...(reason ? { body: { reason } } : {}) }),
  );
  if (!entry) throw new Error("invalid_financial_entry_response");
  return entry;
}

// B-J4-FINANCEIRO-DIA — exclusão lógica (DELETE /financial-entries/:id): o lançamento some do extrato.
// Conciliado (422 entry_reconciled), par de estorno (422 reversal_pair_immutable), liquidação (422
// settlement_entry_immutable) e cheque (422 cheque_entry_immutable) são recusados pelo servidor.
// `reason`: o mesmo do estorno.
export async function deleteFinancialEntry(context: FinanceApiContext, entryId: string, reason?: string): Promise<void> {
  await apiRequest<unknown>(`/financial-entries/${encodeURIComponent(entryId)}`, { ...context, method: "DELETE", ...(reason ? { body: { reason } } : {}) });
}
