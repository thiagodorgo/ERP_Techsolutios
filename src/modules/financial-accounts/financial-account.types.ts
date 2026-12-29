import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type FinancialAccountActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω4-1 — Conta financeira (cadastro puro). Chave natural = [tenant_id, name] entre contas ATIVAS
// (unique PARCIAL WHERE is_active=true → 409 duplicate_account; recriar o nome após soft-delete é
// permitido). kind ∈ {cash,bank,wallet} e currency ∈ {BRL} são validados na aplicação. Delete é
// LÓGICO: is_active=false + status='inactive'. openingBalance é Decimal(12,2) ≥ 0 (número no DTO).
export type FinancialAccountKind = "cash" | "bank" | "wallet";

export const FINANCIAL_ACCOUNT_KINDS = ["cash", "bank", "wallet"] as const;
export const FINANCIAL_ACCOUNT_CURRENCIES = ["BRL"] as const;

export type FinancialAccount = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly kind: string;
  readonly currency: string;
  readonly openingBalance: number;
  readonly bankName?: string;
  readonly agency?: string;
  readonly accountNumber?: string;
  readonly document?: string;
  readonly notes?: string;
  readonly status: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListFinancialAccountInput = {
  readonly tenantId: string;
  readonly includeInactive: boolean;
  readonly kind?: string;
  // B-LEG-M04-01 — busca textual (nome/banco/número/documento), contrato do "procurar" (financeiro-014).
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
  // B-SEG-FINANCEIRO-PATIO (§4.5-1) — ids das contas que servem a um pátio do ator. Ausente = organização inteira;
  // conjunto vazio falha fechado (nenhuma conta).
  readonly reachableIds?: readonly string[];
};

export type ListFinancialAccountResult = {
  readonly items: readonly FinancialAccount[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — recorte dos pátios vinculados para o ator: só os que ele alcança,
// com o sinal de que há outros vínculos fora do alcance dele (D-DONO-2112-PERGUNTAS-FINANCEIRO, item 4).
export type AccountYardsSlice = {
  readonly yardIds: readonly string[];
  readonly hasMoreYards: boolean;
};

// B-SEG-FINANCEIRO-PATIO (§4.5-1) — leitura pública de conta: o saldo de abertura só sai quando o ator vê a conta
// inteira; senão é null. Escritas (create/update/delete) seguem devolvendo `FinancialAccount` (openingBalance número).
export type FinancialAccountView = Omit<FinancialAccount, "openingBalance"> & { readonly openingBalance: number | null } & AccountYardsSlice;

export type ListFinancialAccountView = {
  readonly items: readonly FinancialAccountView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// B-J4 (f4) — resposta do PUT /financial-accounts/:id/yards: a conta e o recorte dos vínculos para o ator.
export type FinancialAccountYardsView = { readonly id: string } & AccountYardsSlice;

export type CreateFinancialAccountInput = Omit<
  FinancialAccount,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

// PATCH — campos editáveis nesta fatia: name/kind/currency/openingBalance/bank_name/agency/
// account_number/document/notes. currency/openingBalance seguem editáveis (documentado: ainda não
// há movimento; é só o saldo de abertura). O ciclo de vida (is_active/status) é do DELETE lógico.
export type UpdateFinancialAccountInput = {
  readonly tenantId: string;
  readonly financialAccountId: string;
  readonly name?: string;
  readonly kind?: string;
  readonly currency?: string;
  readonly openingBalance?: number;
  readonly bankName?: string;
  readonly agency?: string;
  readonly accountNumber?: string;
  readonly document?: string;
  readonly notes?: string;
  readonly updatedBy?: string;
};

// B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — substituição do conjunto de pátios de uma conta. O ator vai junto:
// o repositório persistente resolve o alcance EFETIVO dentro da própria transação de escrita (sob a trava da conta).
export type ReplaceAccountYardsInput = {
  readonly tenantId: string;
  readonly financialAccountId: string;
  readonly yardIds: readonly string[];
  readonly actor: { readonly tenantId: string; readonly userId: string };
  readonly updatedBy?: string;
};

// linkedYardIds = o conjunto N:N final; effectiveYardIds = N:N ∪ cadastro do pátio (yards.financial_account_id),
// o mesmo alcance de linkedYardIdsTx que decide o 422 account_not_linked_to_yard no recebimento.
export type AccountYardsWriteResult = {
  readonly linkedYardIds: readonly string[];
  readonly effectiveYardIds: readonly string[];
  readonly organizationWide: boolean;
  readonly scopeYardIds: readonly string[];
};

export class FinancialAccountError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialAccountError";
  }
}
