import type {
  ChargeKind,
  ChargeStatement,
  DailyAccrualRun,
  ManualSettlementReceipt,
  ManualSettlementReceiptV2,
  ManualSettlementResult,
  SettlementReversalResult,
  StoredSettlementReversal,
  ProcessCharge,
  RegisterEntryCompositionResult,
  SettleResult,
  SettlementReceiptListItem,
} from "./charge.types.js";
import { invoiceBasisOf, invoiceLineOf, isManualAdjustment } from "./charge.invoice-basis.js";
import type { SettlementPreview } from "./charge.service.js";
import { chargePayableCents, isExigibleCharge } from "./charge.repository.js";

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

// Só no encargo com desconto: o valor pelo qual a nota de serviço sai. O valor lançado (`totalAmount`) não muda.
function toInvoiceAmount(charge: ChargeStatement["lines"][number], book: ChargeStatement["lines"]) {
  const { totalAmount } = invoiceLineOf(charge, book);
  return totalAmount === charge.totalAmount ? {} : { invoiceAmount: totalAmount };
}

// Memória de cálculo (RN-DIA-06) — linhas discriminadas + subtotais por kind + status do teto + projeção até asOf.
export function toChargeStatementDto(statement: ChargeStatement, authorNames: ReadonlyMap<string, string> = new Map()) {
  return {
    processId: statement.processId,
    ...(statement.exemption ? { exemption: {
      reason: statement.exemption.reason,
      authorName: authorNames.get(statement.exemption.actorUserId) ?? "Operador registrado",
      registeredAt: statement.exemption.registeredAt,
    } } : {}),
    ...(statement.dailyPending ? { dailyPending: { code: statement.dailyPending.code, message: statement.dailyPending.message, count: statement.dailyPending.count } } : {}),
    legacyRemovalState: statement.legacyRemovalState,
    currency: statement.currency,
    lines: statement.lines.map((charge) => ({
      ...toProcessChargeDto(charge, authorNames),
      ...toInvoiceAmount(charge, statement.lines),
      ...(!isExigibleCharge(charge) || chargePayableCents(charge, statement.lines) === 0 ? { paymentNotRequired: true } : {}),
      // Só no ajuste manual, cujo `settledAt` é sempre nulo: diz à tela se o acréscimo já foi pago junto com o encargo.
      ...(isManualAdjustment(charge) ? { invoiceBasis: invoiceBasisOf(charge, statement.lines).basis } : {}),
    })),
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
    projectedSubtotals: statement.projection && !statement.projection.blocked
      ? statement.projection.lines.length > 0
        ? [{ kind: "DAILY", kindLabel: KIND_LABELS.DAILY, total: statement.projection.total }]
        : []
      : null,
    projectedTotal: statement.projection?.total ?? null,
    projectedBalance: statement.projection?.balance ?? null,
    projectionBlocked: statement.projection?.blocked ?? null,
    // Só em veículo do sistema antigo em conferência; nos demais as chaves não existem (contrato de hoje).
    ...(statement.underReview ? { underReviewLabel: "Em conferência" } : {}),
    ...(statement.projection?.blockedBy ? { projectionBlockedBy: statement.projection.blockedBy } : {}),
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

// B-LEG-M03-08a — resposta do estorno da quitação. Allowlist fechada: sem organização, título, lançamento nem ator (só o
// nome de quem estornou, já resolvido; sem nome, nulo — o identificador nunca sai).
export function toSettlementReversalDto(result: SettlementReversalResult, reversedByName: string | null) {
  return {
    id: result.reversal.id,
    settlementId: result.reversal.settlementId,
    reversedAt: result.reversal.occurredAt.toISOString(),
    reversedByName,
    reason: result.reversal.reason,
    amount: result.amount,
    currency: result.currency,
    reopenedChargeCount: result.reversal.reopenedChargeCount,
    replayed: result.replayed,
  };
}

// O recibo (retrato gravado, sem mudança) mais a marca do estorno: nula enquanto o ato vale.
export function toManualSettlementReceiptDetailDto(
  receipt: ManualSettlementReceipt,
  reversal: StoredSettlementReversal | null,
  reversedByName: string | null,
) {
  return {
    ...toManualSettlementReceiptDto(receipt),
    reversal: reversal
      ? { reversedAt: reversal.occurredAt.toISOString(), reversedByName, reason: reversal.reason }
      : null,
  };
}

// B-LEG-M03-04d — linha da lista de recibos do processo. Allowlist fechada de 6 chaves (B-LEG-M03-08a: `reversedAt`), campo a campo.
export function toSettlementReceiptListItemDto(item: SettlementReceiptListItem) {
  return {
    id: item.id,
    paidAt: item.paidAt.toISOString(),
    amount: item.amount,
    currency: item.currency,
    paymentMethod: item.paymentMethod, // SETTLEMENT_LIST_ALLOWLIST
    reversedAt: item.reversedAt ? item.reversedAt.toISOString() : null,
  };
}

// B-LEG-M03-04b — detalhe/reimpressão do snapshot. Allowlist explícita: não há tenant, ator, storage ou token.
export function toManualSettlementReceiptDto(receipt: ManualSettlementReceipt) {
  if (receipt.version === 2) {
    return toManualSettlementReceiptV2Dto(receipt);
  }
  return {
    version: 1 as const,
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

// B-LEG-M03-04b (F2b) — recibo v2: os 32 campos do impresso legado + o CNPJ do timbre, todos do SNAPSHOT (nunca de
// fonte viva). Allowlist explícita, campo a campo: o JSON interno guarda branchId/logoAttachmentId para a rota
// binária do logo congelado, mas eles NÃO saem aqui — o cliente só recebe `logoAvailable`. Sem tenant, ator,
// storage key, path, bucket, base64 ou token.
function toManualSettlementReceiptV2Dto(receipt: ManualSettlementReceiptV2) {
  const letterhead = receipt.letterhead;
  return {
    version: 2 as const,
    ...(receipt.dailyGroupingVersion === 1 ? { dailyGroupingVersion: 1 as const } : {}),
    ...(receipt.origin === "online" ? {
      origin: receipt.origin,
      ...(receipt.postingDate ? { postingDate: receipt.postingDate } : {}),
      ...(receipt.allocations ? { allocations: receipt.allocations } : {}),
    } : {}),
    id: receipt.settlementId,
    processId: receipt.processId,
    titleId: receipt.titleId,
    entryId: receipt.entryId,
    originalAmount: receipt.amount,
    paidAmount: receipt.amount, // 30
    paidAt: receipt.paidAt, // 31
    issuedAt: receipt.issuedAt, // 8
    paymentMethod: receipt.paymentMethod,
    accountId: receipt.accountId,
    currency: receipt.currency,
    partyName: receipt.payer.name, // 20 (legado)
    ...(receipt.ownerName ? { ownerName: receipt.ownerName } : {}),
    payer: {
      name: receipt.payer.name, // 20
      documentType: receipt.payer.documentType,
      document: receipt.payer.document, // 21
    },
    note: receipt.note ?? null, // 29
    settledTotal: receipt.settledTotal,
    letterhead: {
      logoAvailable: letterhead.logoAttachmentId !== null, // 1
      legalName: letterhead.legalName, // 2
      street: letterhead.street, // 3
      number: letterhead.number, // 3
      district: letterhead.district, // 4
      city: letterhead.city, // 5
      state: letterhead.state, // 5
      phone: letterhead.phone, // 6
      email: letterhead.email, // 7
      cnpj: letterhead.cnpj, // CNPJ do timbre
      signatoryName: letterhead.legalName, // 32 — a mesma filial, sem segunda resolução
    },
    entry: { date: receipt.entry.date, time: receipt.entry.time, timezone: receipt.entry.timezone }, // 9, 10
    ...(receipt.entryNotice ? { entryNotice: receipt.entryNotice } : {}),
    call: { origin: receipt.call.origin, removalDocumentNumber: receipt.call.removalDocumentNumber }, // 11, 12
    vehicle: {
      type: receipt.vehicle.type, // 13
      plate: receipt.vehicle.plate, // 14
      brand: receipt.vehicle.brand, // 15
      model: receipt.vehicle.model, // 16
      color: receipt.vehicle.color, // 17
      chassis: receipt.vehicle.chassis, // 18
      renavam: receipt.vehicle.renavam, // 19
    },
    billingPeriod: { start: receipt.billingPeriod.start, end: receipt.billingPeriod.end }, // 28
    lines: receipt.lines.map((line) => ({
      chargeId: line.chargeId,
      kind: line.kind,
      kindLabel: KIND_LABELS[line.kind], // 23
      refDate: line.refDate ?? null,
      description: line.description ?? null, // 22
      quantity: line.quantity, // 24
      quantityCap: line.quantityCap, // 25
      unitAmount: line.unitAmount, // 26
      amount: line.amount, // 27
      billingMode: line.billingMode,
      periodSeq: line.periodSeq,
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
    remainingCount: run.remainingCount ?? null,
    sliceCount: run.sliceCount,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    createdAt: run.createdAt.toISOString(),
  };
}

// B-FECHA-BALCAO-QUITACAO-TELA — prévia da quitação. Allowlist fechada, campo a campo: sem saldo de conta, organização, nome
// de pessoa nem placa. Contrato em API_CONTRACTS.md (settlement_preview).
export function toSettlementPreviewDto(preview: SettlementPreview) {
  return {
    kind: preview.kind,
    amount: preview.amount,
    currency: preview.currency,
    chargeCount: preview.chargeCount,
    reversedDailyCount: preview.reversedDailyCount,
    account: preview.account === null ? null : { id: preview.account.id, name: preview.account.name }, // PREVIEW_ACCOUNT_ALLOWLIST
    accountProblem: preview.accountProblem,
    today: preview.today,
    earliestPaidOn: preview.earliestPaidOn,
    cashSessionOpen: preview.cashSessionOpen,
    dailyPending: preview.dailyPending === null ? null : { code: preview.dailyPending.code, message: preview.dailyPending.message },
  };
}
