import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import type { CreateSettlementBatchInput, SettlementBatchResult, SettlementBatchStatus, SettlementBatchActor, SettlementBatchAccountOption, SettlementBatchDetails, SettlementBatchList, SettlementBatchListQuery } from "./financial-settlement-batch.types.js";

export type StoredSettlementBatch = SettlementBatchResult & {
  readonly requestFingerprint: string;
};

export type CreateSettlementBatchRecord = Omit<CreateSettlementBatchInput, "titles"> & {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestFingerprint: string;
  readonly status: SettlementBatchStatus;
};

/**
 * B-J4 (ET-3 c) — a unidade do lote: UMA transação, com o contexto financeiro da baixa (`fin`) dentro dela. Título,
 * lançamento e cheque se escrevem só por `fin`; aqui fica o que é próprio do lote.
 */
export interface SettlementBatchTransaction {
  readonly fin: FinancialUowContext;
  canAccessYard(tenantId: string, userId: string, yardId: string): Promise<boolean>;
  findReplay(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementBatch | undefined>;
  linkedYardIds(tenantId: string, accountId: string): Promise<readonly string[]>;
  /** Trava os caixas abertos por id e devolve conta → caixa. `required`: conta sem caixa aberto dá 422 cash_session_required. */
  lockCashSessions(tenantId: string, yardId: string, accountIds: readonly string[], required: boolean): Promise<ReadonlyMap<string, string>>;
  /** Conta existente, ativa e na moeda do lote. */
  reserveAccounts(tenantId: string, currency: string, accountIds: readonly string[]): Promise<void>;
  listAccounts(tenantId: string, yardId: string, currency: string): Promise<readonly SettlementBatchAccountOption[]>;
  chequeNumberInUse(tenantId: string, accountId: string, chequeNumber: string): Promise<boolean>;
  listBatches(actor: SettlementBatchActor, query: SettlementBatchListQuery): Promise<SettlementBatchList | undefined>;
  getBatch(actor: SettlementBatchActor, id: string): Promise<SettlementBatchDetails | undefined>;
  createBatch(input: CreateSettlementBatchRecord): Promise<{ readonly id: string }>;
}

export interface FinancialSettlementBatchUow {
  run<T>(tenantId: string, work: (ctx: SettlementBatchTransaction) => Promise<T>): Promise<T>;
}
