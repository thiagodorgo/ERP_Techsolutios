import { readAllPages } from "../../../services/api/read-all-pages";
import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptFinancialAccountBalance, adaptFinancialAccountResponse, adaptFinancialAccountsResponse } from "./financial-accounts.adapter";
import type {
  CreateFinancialAccountPayload,
  FinancialAccount,
  FinancialAccountBalance,
  FinancialAccountsApiContext,
  FinancialAccountsData,
  FinancialAccountsQuery,
  UpdateFinancialAccountPayload,
} from "./financial-accounts.types";

// B-SAN3-12b — serviço das contas. Leitura: modo mock → vazio honesto; erro real → `fallback` com motivo (a tela mostra
// erro, nunca lista vazia — F9). Escrita: o erro do backend NÃO é engolido (o formulário precisa do `reason`).

const EMPTY = { limit: 0, offset: 0, total: 0 } as const;

export async function listFinancialAccounts(context: FinancialAccountsApiContext): Promise<FinancialAccountsData> {
  if (isMockMode()) return { items: [], pagination: { ...EMPTY }, source: "mock" };
  try {
    return await readAllPages(async ({ limit, offset }) =>
      adaptFinancialAccountsResponse(await apiRequest<unknown>("/financial-accounts?limit=" + limit + (offset ? "&offset=" + offset : ""), context), "api"),
    );
  } catch {
    return { items: [], pagination: { ...EMPTY }, source: "fallback", fallbackReason: "Não foi possível consultar as contas." };
  }
}

export async function getFinancialAccount(context: FinancialAccountsApiContext, accountId: string): Promise<FinancialAccount | null> {
  if (isMockMode()) return null;
  try {
    const account = adaptFinancialAccountResponse(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}`, context));
    return account?.id === accountId ? account : null;
  } catch {
    return null;
  }
}

/** Saldo de UMA conta, somado no servidor. Falha → null (a tela mostra "saldo indisponível"). */
export async function getFinancialAccountBalance(context: FinancialAccountsApiContext, accountId: string): Promise<FinancialAccountBalance | null> {
  if (isMockMode()) return null;
  try {
    return adaptFinancialAccountBalance(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}/balance`, context));
  } catch {
    return null;
  }
}

export async function createFinancialAccount(context: FinancialAccountsApiContext, payload: CreateFinancialAccountPayload): Promise<FinancialAccount> {
  const account = adaptFinancialAccountResponse(await apiRequest<unknown>("/financial-accounts", { ...context, method: "POST", body: payload }));
  if (!account) throw new Error("invalid_financial_account_response");
  return account;
}

/** B-LEG-M04-07 (07d) — a lista da tela Contas: o servidor busca, filtra e pagina. A falha chega à tela como erro. */
export async function searchFinancialAccounts(context: FinancialAccountsApiContext, query: FinancialAccountsQuery): Promise<FinancialAccountsData> {
  const params = new URLSearchParams({ limit: String(query.limit), offset: String(query.offset) });
  if (query.search) params.set("search", query.search);
  if (query.kind) params.set("kind", query.kind);
  if (query.includeInactive) params.set("include_inactive", "true");
  const response = await apiRequest<{ items?: unknown }>(`/financial-accounts?${params}`, context);
  if (!Array.isArray(response?.items)) throw new Error("invalid_financial_accounts_response");
  return adaptFinancialAccountsResponse(response, "api");
}

/** A conta inteira, com agência e número, para abrir a edição. Aqui a falha não vira `null`. */
export async function readFinancialAccount(context: FinancialAccountsApiContext, accountId: string): Promise<FinancialAccount> {
  const account = adaptFinancialAccountResponse(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}`, context));
  if (account?.id !== accountId) throw new Error("invalid_financial_account_response");
  return account;
}

export async function updateFinancialAccount(context: FinancialAccountsApiContext, accountId: string, patch: UpdateFinancialAccountPayload): Promise<FinancialAccount> {
  const account = adaptFinancialAccountResponse(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}`, { ...context, method: "PATCH", body: patch }));
  if (!account) throw new Error("invalid_financial_account_response");
  return account;
}

/** Desativar não apaga: a conta sai das listas de escolha e o extrato dela continua disponível. */
export async function deactivateFinancialAccount(context: FinancialAccountsApiContext, accountId: string): Promise<void> {
  await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}`, { ...context, method: "DELETE" });
}
