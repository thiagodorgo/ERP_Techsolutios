import { isDeepStrictEqual } from "node:util";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { formatCents } from "../reports/billing/billing.money.js";
import type { PayoutLedgerReach } from "./payout-ledger.types.js";
import { PAYOUT_DISPATCH_NEEDS_REVIEW, payoutProofHash } from "./payout-outbox.types.js";
import { appendPayoutOutboxEventTx } from "./payout-outbox-prisma.repository.js";
import type { NewObligationPaymentConfirmation, PayoutObligationReceiptDecision } from "./payout-obligation.types.js";
import type { PayoutReconciliationTarget } from "./payout-reconciliation-prisma.repository.js";
import { requestPayoutRefundTx, type PayoutRefundRequest } from "./payout-refund.service.js";
import { PayoutError, type PayoutActor } from "./payout.types.js";

// B-LEG-M05-03 (F3) — conferência de um pagamento: o que foi confirmado, o que já foi creditado e onde os fatos
// gravados divergem. Só leitura: não consulta o provedor, não baixa parte e não decide devolução.

export type PayoutRefundCaseStatus = "OPEN" | "RECOVERY_REQUIRED";

export type PayoutReceiptFact = {
  /** Recibo deste pagamento; falso quando é o outro pagamento da mesma obrigação. */
  readonly ownPayment: boolean;
  readonly channel: "NEW" | "LEGACY";
  readonly kind: "PRIMARY" | "DUPLICATE_HELD";
  readonly expectedCents: bigint;
  readonly accumulatedCents: bigint;
  readonly confirmedAt: string;
  readonly refundCase: PayoutRefundCaseStatus | null;
};

export type PayoutReconciliationFacts = {
  readonly intentId: string;
  readonly payoutId: string;
  readonly settled: boolean;
  readonly paidAt: Date | null;
  readonly grossCents: bigint;
  /** true quando há livro da cobrança (impound_payment_ledgers); o esperado passa a ser o total do livro. */
  readonly hasBook: boolean;
  /** Partes a creditar fora da plataforma; a margem interna não entra. */
  readonly parts: { readonly total: number; readonly settled: number; readonly amountCents: bigint; readonly creditedCents: bigint };
  readonly retainedCents: bigint;
  readonly dispatchNeedsReview?: boolean;
  readonly receipts: readonly PayoutReceiptFact[];
};

export const PAYOUT_DIVERGENCES = [
  "duplicate_payment", "paid_above_expected", "receipt_without_settled_payment", PAYOUT_DISPATCH_NEEDS_REVIEW,
] as const;
export type PayoutDivergence = (typeof PAYOUT_DIVERGENCES)[number];
export type PayoutReconciliationState = "not_settled" | "awaiting_confirmation" | "awaiting_credits" | "reconciled" | "needs_review";

export interface PayoutReconciliationReader {
  find(reach: PayoutLedgerReach, intentId: string): Promise<PayoutReconciliationFacts | null>;
}

/** Sem banco não há livro: nenhum pagamento é encontrado. */
export class EmptyPayoutReconciliationReader implements PayoutReconciliationReader {
  async find() {
    return null;
  }
}

export function payoutDivergences(
  { settled, receipts, grossCents, hasBook, dispatchNeedsReview }: Pick<PayoutReconciliationFacts,
    "settled" | "receipts" | "grossCents" | "hasBook" | "dispatchNeedsReview">,
): PayoutDivergence[] {
  const own = receipts.filter((receipt) => receipt.ownPayment);
  // Esperado da conciliação: o total do livro da cobrança (grossCents) quando há livro. Sem livro
  // (cobrança antiga), o comportamento atual permanece: compara com o esperado do próprio recibo.
  const expectedOf = (receipt: PayoutReceiptFact): bigint => (hasBook ? grossCents : receipt.expectedCents);
  const present: Readonly<Record<PayoutDivergence, boolean>> = {
    duplicate_payment: receipts.some((receipt) => receipt.kind === "DUPLICATE_HELD"),
    paid_above_expected: own.some((receipt) => receipt.accumulatedCents > expectedOf(receipt)),
    receipt_without_settled_payment: !settled && own.length > 0,
    [PAYOUT_DISPATCH_NEEDS_REVIEW]: dispatchNeedsReview === true,
  };
  return PAYOUT_DIVERGENCES.filter((code) => present[code]);
}

function stateOf(facts: PayoutReconciliationFacts, divergences: readonly PayoutDivergence[]): PayoutReconciliationState {
  if (divergences.length > 0) return "needs_review";
  if (!facts.settled) return "not_settled";
  // Pagamento quitado não prova repasse: sem recibo confirmado, nada é dado como creditado.
  if (!facts.receipts.some((receipt) => receipt.ownPayment)) return "awaiting_confirmation";
  if (facts.parts.settled < facts.parts.total || facts.retainedCents > 0n) return "awaiting_credits";
  return "reconciled";
}

/** Allowlist da resposta: referência de pagamento, de crédito, de conta, de evidência e a chave da obrigação ficam no banco. */
export function toPayoutReconciliation(facts: PayoutReconciliationFacts) {
  const divergences = payoutDivergences(facts);
  return {
    intentId: facts.intentId,
    payoutId: facts.payoutId,
    state: stateOf(facts, divergences),
    paidAt: facts.paidAt,
    expectedAmount: formatCents(facts.grossCents),
    credits: {
      parts: facts.parts.total,
      settledParts: facts.parts.settled,
      amount: formatCents(facts.parts.amountCents),
      creditedAmount: formatCents(facts.parts.creditedCents),
      retainedAmount: formatCents(facts.retainedCents),
    },
    receipts: facts.receipts.map((receipt) => ({
      ownPayment: receipt.ownPayment,
      channel: receipt.channel,
      kind: receipt.kind,
      expectedAmount: formatCents(receipt.expectedCents),
      receivedAmount: formatCents(receipt.accumulatedCents),
      confirmedAt: receipt.confirmedAt,
      refundCase: receipt.refundCase,
    })),
    divergences,
  };
}

type ReachResolver = (input: { readonly tenantId: string; readonly actorUserId: string }) => Promise<EffectiveUserAccessScope>;

// B-LEG-M05-03 F3 escrita — o retorno oficial à mão converge para o MESMO serviço idempotente
// do webhook (persistPayoutObligationReceipt). `PayoutReconciliationWriter` é a porta que a
// implementação Prisma fecha com o produtor F1; o double de teste a troca sem rede.

export type PayoutReconciliationWriter = {
  findCharge(reach: PayoutLedgerReach, intentId: string): Promise<PayoutReconciliationTarget | null>;
  readOfficial(reach: PayoutLedgerReach, intentId: string, target: PayoutReconciliationTarget): Promise<PayoutReconciliationWriteBody | null>;
  record(tenantId: string, processId: string, payment: NewObligationPaymentConfirmation): Promise<PayoutObligationReceiptDecision>;
};

export type PayoutReconciliationWriteBody = {
  readonly provider?: string;
  readonly paymentRef: string;
  readonly currency: string;
  readonly accumulatedCents: number;
  readonly confirmedAt: string;
  readonly evidenceRef: string;
  readonly obligationKey: string;
  readonly expectedCents: number;
  readonly recipientCredits: readonly {
    readonly recipientRef: string;
    readonly creditRef: string;
    readonly creditedCents: number;
    readonly creditedAt: string;
  }[];
  readonly state: NewObligationPaymentConfirmation["state"];
};

/**
 * Verificação/correlação do retorno (M-WEBHOOK): moeda e provedor batem com a cobrança,
 * valores são centavos inteiros e as referências/timestamp são válidos. Sem isso, a
 * confirmação à mão não registra nada (resposta de erro nunca coexiste com estado concluído).
 */
export function verifyPayoutWebhookEvent(
  payment: PayoutReconciliationWriteBody,
  expected: { readonly currency: string; readonly provider: string },
): { ok: true } | { ok: false; reason: string } {
  if (payment.provider !== undefined && payment.provider !== expected.provider) return { ok: false, reason: "provider_mismatch" };
  if (payment.currency !== expected.currency || !/^[A-Z]{3}$/.test(expected.currency)) return { ok: false, reason: "currency_mismatch" };
  if (!Number.isSafeInteger(payment.expectedCents) || payment.expectedCents <= 0) return { ok: false, reason: "invalid_amount" };
  if (!Number.isSafeInteger(payment.accumulatedCents) || payment.accumulatedCents <= 0) return { ok: false, reason: "invalid_amount" };
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(payment.confirmedAt) || !Number.isFinite(Date.parse(payment.confirmedAt))) return { ok: false, reason: "invalid_timestamp" };
  if (!hasText(payment.paymentRef) || !hasText(payment.evidenceRef) || !hasText(payment.obligationKey)) return { ok: false, reason: "missing_reference" };
  if (!["PAID", "PARTIALLY_PAID", "PENDING"].includes(payment.state)) return { ok: false, reason: "invalid_state" };
  return { ok: true };
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export type PayoutReconciliationWriteView = {
  readonly intentId: string;
  readonly recorded: boolean;
  readonly state: "replayed" | "recorded" | "needs_review";
  readonly reason?: string;
  readonly receipt?: {
    readonly kind: "PRIMARY" | "DUPLICATE_HELD";
    readonly payout?: "HELD" | "RELEASABLE" | "LEGACY_RECONCILIATION" | "NO_NEW_PAYOUT";
    readonly refundCase?: "OPEN" | "RECOVERY_REQUIRED";
  };
};

export function toPayoutReconciliationWrite(intentId: string, decision: PayoutObligationReceiptDecision): PayoutReconciliationWriteView {
  if (decision.status === "REVIEW") return { intentId, recorded: false, state: "needs_review", reason: decision.reason };
  const receipt = decision.receipt;
  return {
    intentId,
    recorded: true,
    state: decision.status === "REPLAY" ? "replayed" : "recorded",
    receipt: {
      kind: receipt.kind,
      ...(decision.status === "NEW_RECEIPT" ? { payout: decision.payout } : {}),
      ...(receipt.kind === "DUPLICATE_HELD" ? { refundCase: receipt.refundCase.status } : {}),
    },
  };
}

export class PayoutReconciliationService {
  constructor(
    private readonly reader: PayoutReconciliationReader,
    private readonly reachOf: ReachResolver = resolveActorReach,
    private readonly writer?: PayoutReconciliationWriter,
    private readonly client?: PrismaClient,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async get(actor: PayoutActor, intentId: string) {
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    const facts = await this.reader.find(
      { tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) }, intentId,
    );
    if (!facts) throw new PayoutError(404, "not_found", "Payout resource was not found.");
    return toPayoutReconciliation(facts);
  }

  async reconcile(actor: PayoutActor, intentId: string, body: PayoutReconciliationWriteBody): Promise<PayoutReconciliationWriteView> {
    if (!this.writer) throw new PayoutError(503, "unavailable", "Reconciliation is not available.");
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    const reach = { tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) };
    const target = await this.writer.findCharge(reach, intentId);
    if (!target) throw new PayoutError(404, "not_found", "Payout resource was not found.");
    const unverified = () => new PayoutError(422, "unverified_return", "Official return could not be verified.");
    if (target.expectedCents === null) return { intentId, recorded: false, state: "needs_review", reason: "UNVERIFIED_PAYMENT" };
    if (!verifyPayoutWebhookEvent(body, target).ok || body.expectedCents !== target.expectedCents) throw unverified();

    const official = await this.writer.readOfficial(reach, intentId, target);
    if (!official) return { intentId, recorded: false, state: "needs_review", reason: "UNVERIFIED_PAYMENT" };
    const asserted = { ...body, provider: body.provider ?? target.provider };
    if (!verifyPayoutWebhookEvent(official, target).ok || official.expectedCents !== target.expectedCents ||
        !isDeepStrictEqual(asserted, official)) throw unverified();

    const decision = await this.writer.record(actor.tenantId, target.processId, {
      tenantId: actor.tenantId, yardId: target.yardId, channel: "NEW", obligationKey: official.obligationKey,
      paymentRef: official.paymentRef, expectedCents: official.expectedCents, state: official.state, currency: official.currency,
      accumulatedCents: official.accumulatedCents, confirmedAt: official.confirmedAt, evidenceRef: official.evidenceRef,
      recipientCredits: official.recipientCredits,
    });
    return toPayoutReconciliationWrite(intentId, decision);
  }

  async requestRefund(actor: PayoutActor, chargeId: string, input: PayoutRefundRequest) {
    if (!this.client) throw new PayoutError(503, "unavailable", "Refund requests are not available.");
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    return withTenantRls(this.client, actor.tenantId, (tx) => requestPayoutRefundTx(tx, {
      ...input, tenantId: actor.tenantId, chargeId, yardIds: scope.organizationWide ? null : [...scope.yardIds],
      occurredAt: this.clock(),
    }));
  }

  /**
   * Confirmação à mão do caso de devolução (motivo + prova externa obrigatórios). Grava a
   * intenção durável na fila de captura (nunca marca REFUNDED sem o débito do provedor — o
   * drenador/execução é do M05-11). Idempotente por caso.
   */
  async confirmDuplicateRefundCase(actor: PayoutActor, caseId: string, input: { reason: string; evidenceRef: string }) {
    if (!this.client) throw new PayoutError(503, "unavailable", "Case confirmation is not available.");
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; yard_id: string }>>`
        SELECT d.id, d.status, r.yard_id
        FROM duplicate_payment_refund_cases d
        JOIN payout_obligation_receipts r ON r.tenant_id = d.tenant_id AND r.id = d.receipt_id
        WHERE d.tenant_id = ${actor.tenantId}::uuid AND d.id = ${caseId}::uuid
      `;
      const row = rows[0];
      if (!row) throw new PayoutError(404, "not_found", "Payout resource was not found.");
      if (!scope.organizationWide && ![...scope.yardIds].includes(row.yard_id)) {
        throw new PayoutError(404, "not_found", "Payout resource was not found.");
      }
      await appendPayoutOutboxEventTx(tx, {
        tenantId: actor.tenantId, aggregateType: "refund", aggregateId: caseId, eventType: "duplicate_refund_case_confirmed",
        target: "stripe", idempotencyKey: `dup-confirm:${caseId}`, occurredAt: this.clock(),
        payload: { caseId, status: row.status, reason: input.reason, verification_hash: payoutProofHash(input.evidenceRef) },
      });
      return { caseId, status: row.status, confirmed: true };
    });
  }
}
