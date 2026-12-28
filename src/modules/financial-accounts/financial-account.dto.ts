import type { FinancialAccount, FinancialAccountView, ListFinancialAccountView } from "./financial-account.types.js";

// §2.8 — a resposta OMITE tenant_id (resolvido pelo ator). openingBalance sai como number, ou null quando o
// ator não vê a conta inteira (B-SEG-FINANCEIRO-PATIO, §4.5-1).
// createdBy/updatedBy são UUID interno (padrão dos vizinhos). Sem token/path/bucket/base64.
export function toFinancialAccountDto(account: FinancialAccount | FinancialAccountView) {
  return {
    id: account.id,
    name: account.name,
    kind: account.kind,
    currency: account.currency,
    openingBalance: account.openingBalance,
    bankName: account.bankName ?? null,
    agency: account.agency ?? null,
    accountNumber: account.accountNumber ?? null,
    document: account.document ?? null,
    notes: account.notes ?? null,
    status: account.status,
    isActive: account.isActive,
    createdBy: account.createdBy ?? null,
    updatedBy: account.updatedBy ?? null,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

// B-J4 (f4) — o detalhe traz os pátios vinculados que o ator alcança e o sinal de que há outros (yardIds/hasMoreYards).
export function toFinancialAccountDetailDto(account: FinancialAccountView) {
  return {
    ...toFinancialAccountDto(account),
    yardIds: account.yardIds,
    hasMoreYards: account.hasMoreYards,
  };
}

export function toFinancialAccountListDto(result: ListFinancialAccountView) {
  return {
    items: result.items.map((account) => ({
      id: account.id,
      name: account.name,
      kind: account.kind,
      currency: account.currency,
      openingBalance: account.openingBalance,
      bankName: account.bankName ?? null,
      status: account.status,
      isActive: account.isActive,
      createdAt: account.createdAt.toISOString(),
      // B-J4 (f4) — vínculos visíveis ao ator; hasMoreYards acusa os que estão fora do alcance dele.
      yardIds: account.yardIds,
      hasMoreYards: account.hasMoreYards,
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
