import type { FinancialAccountBalance, FinancialEntry, FinancialStatementResult, ListFinancialEntryResult } from "./financial-entry.types.js";

/** O texto do contra-lançamento. O original é achado por `reversalOf`; o código dele nunca vai para o texto. */
export function reversalDescription(reason?: string): string {
  return reason === undefined ? "Estorno de lançamento" : `Estorno de lançamento. Motivo: ${reason}`;
}

const LEGACY_REVERSAL_CODE = /^Estorno de [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=$|\.)/i;

/** Estornos já gravados trazem o código interno do original na descrição: na saída ele vira texto legível. */
export function publicEntryDescription(description: string | undefined): string | null {
  return description?.replace(LEGACY_REVERSAL_CODE, "Estorno de lançamento") ?? null;
}

// §2.8 — a resposta OMITE tenant_id (resolvido pelo ator), deleted_at (só expõe `active`) e o
// client_action_id (token opaco de idempotência). amount sai como number. direction/payment_method/
// category/competencia são valores de NEGÓCIO (não segredo/UUID) → OK expor. Expõe reconciled (bool) e os
// metadados de conciliação (Ω4-5): divergenceType/reconciliationRef/reconciledAt/reconciledBy. reconciledBy
// (UUID) tem paridade com createdBy/updatedBy já expostos — não é nova classe de vazamento.
export function toFinancialEntryDto(entry: FinancialEntry) {
  return {
    id: entry.id,
    accountId: entry.accountId,
    titleId: entry.titleId ?? null,
    yardId: entry.yardId ?? null,
    settlement_batch_id: entry.settlementBatchId ?? null,
    cashSessionId: entry.cashSessionId ?? null,
    direction: entry.direction,
    amount: entry.amount,
    currency: entry.currency,
    paymentMethod: entry.paymentMethod,
    category: entry.category ?? null,
    financialCategoryId: entry.financialCategoryId ?? null,
    occurredAt: entry.occurredAt.toISOString(),
    competencia: entry.competencia,
    description: publicEntryDescription(entry.description),
    reversalOf: entry.reversalOf ?? null,
    reconciled: entry.reconciled,
    divergenceType: entry.divergenceType ?? null,
    reconciliationRef: entry.reconciliationRef ?? null,
    reconciledAt: entry.reconciledAt ? entry.reconciledAt.toISOString() : null,
    reconciledBy: entry.reconciledBy ?? null,
    active: entry.deletedAt == null,
    createdBy: entry.createdBy ?? null,
    updatedBy: entry.updatedBy ?? null,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

export function toFinancialEntryListDto(result: ListFinancialEntryResult) {
  return {
    items: result.items.map((entry) => ({
      id: entry.id,
      accountId: entry.accountId,
      titleId: entry.titleId ?? null,
      yardId: entry.yardId ?? null,
      settlement_batch_id: entry.settlementBatchId ?? null,
      cashSessionId: entry.cashSessionId ?? null,
      direction: entry.direction,
      amount: entry.amount,
      currency: entry.currency,
      paymentMethod: entry.paymentMethod,
      category: entry.category ?? null,
      financialCategoryId: entry.financialCategoryId ?? null,
      occurredAt: entry.occurredAt.toISOString(),
      competencia: entry.competencia,
      // B-SAN3-12a (§4.7) — a lista passa a trazer a descrição e os metadados de conciliação: `reconciled` +
      // `reconciledAt` são o estado que o CAS da conciliação espera (§4.6); `updatedAt` para a tela.
      description: publicEntryDescription(entry.description),
      reversalOf: entry.reversalOf ?? null,
      reversed: entry.reversed ?? false,
      reconciled: entry.reconciled,
      divergenceType: entry.divergenceType ?? null,
      reconciliationRef: entry.reconciliationRef ?? null,
      reconciledAt: entry.reconciledAt ? entry.reconciledAt.toISOString() : null,
      reconciledBy: entry.reconciledBy ?? null,
      active: entry.deletedAt == null,
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

// Saldo COMPUTADO no backend (front nunca soma). amount/openingBalance/balance como number.
export function toFinancialAccountBalanceDto(balance: FinancialAccountBalance) {
  return {
    accountId: balance.accountId,
    currency: balance.currency,
    openingBalance: balance.openingBalance,
    in: balance.in,
    out: balance.out,
    balance: balance.balance,
    consolidated: balance.consolidated,
  };
}

// B-LEG-M04-04 F1 — extrato com saldo corrente por linha. Wire = camelCase (paridade com o balance);
// centavos sempre INTEIROS (nunca float). A conta expõe name/currency/isActive/openingBalance; o
// lançamento de cada linha sai pelo MESMO DTO `toFinancialEntryDto` (omite tenant_id/client_action_id).
export function toFinancialStatementDto(result: FinancialStatementResult) {
  return {
    consolidated: result.consolidated,
    ...(result.snapshot === undefined ? {} : { snapshot: result.snapshot }),
    account: {
      id: result.account.id,
      name: result.account.name,
      currency: result.account.currency,
      isActive: result.account.isActive,
      openingBalance: result.account.openingBalance,
    },
    openingBalanceCents: result.openingBalanceCents,
    items: result.items.map((item) => ({
      entry: toFinancialEntryDto(item.entry),
      saldoCorrenteCents: item.saldoCorrenteCents,
    })),
    totals: result.totals,
    closingBalanceCents: result.closingBalanceCents,
    accountBalanceCents: result.accountBalanceCents,
    limit: result.limit,
    offset: result.offset,
    total: result.total,
  };
}
