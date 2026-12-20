import type {
  ChargeKind,
  ChargeStatement,
  DailyAccrualRun,
  ManualSettlementReceipt,
  ManualSettlementResult,
  ProcessCharge,
  RegisterEntryCompositionResult,
  SettleResult,
} from "./charge.types.js";

// Labels PT-BR (neutralidade white-label: "pátio/autoridade/órgão", NUNCA termo de público-alvo/"polícia").
const KIND_LABELS: Record<ChargeKind, string> = {
  REMOVAL: "Remoção",
  DAILY: "Diária",
  ADDITIONAL: "Adicional",
  ADJUSTMENT: "Ajuste (correção retroativa)",
};

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado). Superfície do CONSOLE AUTENTICADO
// (charging:read). Valores (money) são a base de cálculo — visíveis a operadores autorizados; sem storage_key/
// token/PII do proprietário. O portal público (owner-portal, PR-16) usará DTO próprio minimizado.
const AUTHOR_NOT_REGISTERED = "não registrado";

export function toProcessChargeDto(charge: ProcessCharge, authorNames: ReadonlyMap<string, string> = new Map()) {
  return {
    id: charge.id,
    processId: charge.processId,
    kind: charge.kind,
    kindLabel: KIND_LABELS[charge.kind],
    periodSeq: charge.periodSeq ?? null,
    refDate: charge.refDate ?? null,
    description: charge.description ?? null,
    quantity: charge.quantity,
    unitAmount: charge.unitAmount,
    totalAmount: charge.totalAmount,
    currency: charge.currency,
    tariffId: charge.tariffId ?? null,
    serviceCatalogId: charge.serviceCatalogId ?? null,
    serviceCatalogName: charge.serviceCatalogName ?? null,
    billingMode: charge.billingMode ?? null,
    informedQuantity: charge.informedQuantity ?? null,
    franchiseApplied: charge.franchiseApplied ?? null,
    capApplied: charge.capApplied ?? null,
    capBaseQuantity: charge.capBaseQuantity ?? null,
    capReached: charge.capReached ?? null,
    adjustmentOfChargeId: charge.adjustmentOfChargeId ?? null,
    settledAt: charge.settledAt ? charge.settledAt.toISOString() : null,
    settlementNote: charge.settlementNote ?? null,
    authorName: (charge.createdBy ? authorNames.get(charge.createdBy) : null) ?? AUTHOR_NOT_REGISTERED,
    createdAt: charge.createdAt.toISOString(),
    updatedAt: charge.updatedAt.toISOString(),
  };
}

export function toProcessChargeListDto(charges: readonly ProcessCharge[], authorNames: ReadonlyMap<string, string> = new Map()) {
  return { items: charges.map((charge) => toProcessChargeDto(charge, authorNames)) };
}

export function toEntryCompositionDto(result: RegisterEntryCompositionResult, authorNames: ReadonlyMap<string, string> = new Map()) {
  return {
    charges: result.charges.map((charge) => toProcessChargeDto(charge, authorNames)),
    exempt: result.receipt.exempt,
    idempotentReplay: result.idempotentReplay,
  };
}

// Memória de cálculo (RN-DIA-06) — linhas discriminadas + subtotais por kind + status do teto + projeção até asOf.
export function toChargeStatementDto(statement: ChargeStatement, authorNames: ReadonlyMap<string, string> = new Map()) {
  return {
    processId: statement.processId,
    currency: statement.currency,
    lines: statement.lines.map((charge) => toProcessChargeDto(charge, authorNames)),
    subtotals: statement.subtotals.map((entry) => ({
      kind: entry.kind,
      kindLabel: KIND_LABELS[entry.kind],
      total: entry.total,
      paid: entry.paid,
      balance: entry.balance,
    })),
    total: statement.total,
    // B-LEG-M03-03b (R-8): pago e saldo vêm prontos do servidor — a tela não soma nem subtrai.
    paidTotal: statement.paidTotal,
    balance: statement.balance,
    // B-LEG-M03-03b (R-9): asOfSource sempre (now | frozen | requested); as linhas simuladas só com ?asOf — sem ele, null.
    asOfSource: statement.asOfSource,
    projectedLines: statement.projection ? statement.projection.lines.map((line) => ({ ...line, kindLabel: KIND_LABELS[line.kind] })) : null,
    projectedTotal: statement.projection?.total ?? null,
    projectedBalance: statement.projection?.balance ?? null,
    projectionBlocked: statement.projection?.blocked ?? null,
    cap: statement.cap
      ? {
          model: statement.cap.model,
          cap: statement.cap.cap,
          capCount: statement.cap.capCount,
          nDue: statement.cap.nDue,
          nCharged: statement.cap.nCharged,
          nAccrue: statement.cap.nAccrue,
          capReached: statement.cap.capReached,
          dailyFreeAllowance: statement.cap.dailyFreeAllowance,
          dailyItemCap: statement.cap.dailyItemCap,
        }
      : null,
    asOf: statement.asOf,
    reconciliationPending: statement.reconciliationPending,
    overAccruedDailies: statement.overAccruedDailies,
  };
}

// Ω5P PR-10a — resultado da QUITAÇÃO (charging:settle). §allowlist: só agregados/refs (settledTotal string,
// contagens, ids quitados) — sem tenant_id/PII/valor-float.
export function toSettleResultDto(result: SettleResult) {
  return {
    settledTotal: result.settledTotal,
    settledCount: result.settledCount,
    estornoCount: result.estornoCount,
    chargeIds: [...result.chargeIds],
  };
}

// B-LEG-M03-04a — resposta do ATO de quitação manual: os campos legados do settle (settledTotal/settledCount/
// estornoCount/chargeIds, agora lidos do recibo — replay devolve corpo IDÊNTICO ao original) + as referências
// do ato (título/recebimento/conta) e o flag de replay. §allowlist: sem tenant_id, sem PII além do que o ato
// já expõe ao operador autorizado, valores em string canônica.
export function toManualSettlementDto(result: ManualSettlementResult) {
  // ATO DE RECONCILIAÇÃO (devido zero): nenhum dinheiro mudou de mão — `settlement: null` diz à tela que não
  // há título, recebimento, conta nem recibo a reimprimir. Os campos legados do settle seguem presentes, para
  // a resposta ter FORMA estável nos dois atos (nenhum campo novo, nenhum código de erro novo).
  if (result.kind === "reconciliation") {
    return {
      settledTotal: result.settledTotal,
      settledCount: result.settledCount,
      estornoCount: result.estornoCount,
      chargeIds: [...result.chargeIds],
      replayed: false,
      settlement: null,
    };
  }
  const receipt = result.receipt;
  return {
    settledTotal: receipt.settledTotal,
    settledCount: receipt.settledCount,
    estornoCount: receipt.estornoCount,
    chargeIds: [...receipt.chargeIds],
    replayed: result.replayed,
    settlement: {
      id: receipt.settlementId,
      titleId: receipt.titleId,
      entryId: receipt.entryId,
      accountId: receipt.accountId,
      paymentMethod: receipt.paymentMethod,
      amount: receipt.amount,
      currency: receipt.currency,
      paidAt: receipt.paidAt,
    },
  };
}

// B-LEG-M03-04b — detalhe/reimpressão do snapshot. Allowlist explícita: não há tenant, ator, storage ou token.
export function toManualSettlementReceiptDto(receipt: ManualSettlementReceipt) {
  return {
    id: receipt.settlementId,
    processId: receipt.processId,
    titleId: receipt.titleId,
    entryId: receipt.entryId,
    originalAmount: receipt.amount,
    paidAmount: receipt.amount,
    paidAt: receipt.paidAt,
    paymentMethod: receipt.paymentMethod,
    accountId: receipt.accountId,
    currency: receipt.currency,
    partyName: receipt.partyName,
    note: receipt.note ?? null,
    settledTotal: receipt.settledTotal,
    lines: receipt.lines.map((line) => ({
      chargeId: line.chargeId,
      kind: line.kind,
      kindLabel: KIND_LABELS[line.kind],
      refDate: line.refDate ?? null,
      description: line.description ?? null,
      amount: line.amount,
    })),
  };
}

export function toDailyAccrualRunDto(run: DailyAccrualRun) {
  return {
    id: run.id,
    runDate: run.runDate,
    status: run.status,
    processedCount: run.processedCount,
    accruedCount: run.accruedCount,
    errorCount: run.errorCount,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
  };
}
