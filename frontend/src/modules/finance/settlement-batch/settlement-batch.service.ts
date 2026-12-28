import { ApiError, apiRequest } from "../../../services/api/client";
import { getFinancialEntry } from "../entries/financial-entries.service";
import type { FinanceApiContext, FinancialEntry } from "../entries/financial-entries.types";
import { financeErrorMessage } from "../entries/finance-errors";
import { getFinancialTitle } from "../titles/financial-titles.service";
import type { FinancialTitle } from "../titles/financial-titles.types";
import type { SettlementBatchBody, SettlementBatchResult } from "./settlement-batch.types";

const PATH = "/financial-title-settlement-batches";

const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** A baixa agrupada. O erro sobe inteiro; resposta sem a forma do contrato também sobe, como resultado incerto. */
export async function createSettlementBatch(context: FinanceApiContext, body: SettlementBatchBody): Promise<SettlementBatchResult> {
  const response = await apiRequest<{ data?: Record<string, unknown> }>(PATH, { ...context, method: "POST", body });
  const data = response?.data;
  if (typeof data?.id !== "string") throw new Error("invalid_settlement_batch_response");
  return { id: data.id, entryIds: ids(data.entryIds), chequeIds: ids(data.chequeIds), replayed: data.replayed === true };
}

/** Leituras pontuais em blocos de 10, para não abrir cem pedidos de uma vez. */
async function inChunks<T>(list: readonly string[], read: (id: string) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  const pending = [...list];
  while (pending.length > 0) out.push(...(await Promise.all(pending.splice(0, 10).map(read))));
  return out;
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

export const readBatchEntries = (context: FinanceApiContext, entryIds: readonly string[]): Promise<FinancialEntry[]> => inChunks(entryIds, (id) => getFinancialEntry(context, id));

const MESSAGES: Readonly<Record<string, string>> = {
  cash_session_required: "O caixa deste pátio está fechado. Abra o caixa para receber em dinheiro, ou escolha outro meio.",
  account_not_linked_to_yard: "Uma das contas escolhidas não atende este pátio. Escolha uma conta ligada ao pátio.",
  settlement_amount_mismatch: "O valor informado não fecha com o saldo de uma das parcelas. Os saldos foram lidos de novo; confira a distribuição.",
  client_action_collision: "Este envio já tinha sido registrado com outros dados. As parcelas foram lidas de novo; confira antes de registrar.",
  cheque_number_exists: "Já existe um cheque com este número nesta conta. Confira o número.",
  check_shared_across_titles: "O mesmo cheque foi usado em mais de uma parcela. Cada cheque quita uma parcela só.",
  check_must_cover_title_alone: "A parcela paga em cheque não pode ter outro meio de pagamento.",
  cheque_create_forbidden: "Seu perfil não registra cheques. Escolha outro meio de pagamento.",
  title_has_pending_cheque: "Uma das parcelas já tem um cheque aguardando compensação. Volte e desmarque essa parcela.",
  settlement_batch_too_large: "São mais de 100 pagamentos de uma vez. Divida em baixas menores.",
  settlement_batch_timeout: "O servidor demorou demais e nada foi gravado. Tente de novo ou marque menos parcelas.",
  cash_drawer_insufficient: "O dinheiro em caixa não cobre este pagamento.",
  already_reversed: "Este lançamento já foi estornado.",
};

export function batchErrorMessage(error: unknown): string {
  const reason = error instanceof ApiError ? error.reason : undefined;
  return (reason && MESSAGES[reason]) || financeErrorMessage(error);
}

// Num reenvio, estas recusas provam que o primeiro não gravou: ou o servidor só as dá DEPOIS de procurar o envio repetido,
// ou dependem apenas do corpo, que é o mesmo. As outras (acesso, sessão, cadastro) vêm antes e não provam nada.
const NOTHING_RECORDED = new Set([
  "account_inactive",
  "account_not_linked_to_yard",
  "cash_drawer_insufficient",
  "cash_session_required",
  "check_must_cover_title_alone",
  "check_shared_across_titles",
  "cheque_number_exists",
  "client_action_collision",
  "currency_mismatch",
  "direction_mismatch",
  "ledger_conflict_retry",
  "period_closed",
  "settlement_amount_mismatch",
  "settlement_batch_timeout",
  "settlement_batch_too_large",
  "title_already_paid",
  "title_cancelled",
  "title_has_pending_cheque",
]);

/** true quando não dá para saber se o lote foi gravado: sem resposta, 5xx, ou reenvio barrado antes da conferência. */
export function isUncertain(error: unknown, resending: boolean): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.reason && NOTHING_RECORDED.has(error.reason)) return false;
  return resending || error.status >= 500 || error.status === 408;
}
