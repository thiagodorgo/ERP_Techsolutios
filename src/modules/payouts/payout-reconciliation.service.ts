import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { formatCents } from "../reports/billing/billing.money.js";
import type { PayoutLedgerReach } from "./payout-ledger.types.js";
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
  readonly receipts: readonly PayoutReceiptFact[];
};

export const PAYOUT_DIVERGENCES = ["duplicate_payment", "paid_above_expected", "receipt_without_settled_payment"] as const;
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
  { settled, receipts, grossCents, hasBook }: Pick<PayoutReconciliationFacts, "settled" | "receipts" | "grossCents" | "hasBook">,
): PayoutDivergence[] {
  const own = receipts.filter((receipt) => receipt.ownPayment);
  // Esperado da conciliação: o total do livro da cobrança (grossCents) quando há livro. Sem livro
  // (cobrança antiga), o comportamento atual permanece: compara com o esperado do próprio recibo.
  const expectedOf = (receipt: PayoutReceiptFact): bigint => (hasBook ? grossCents : receipt.expectedCents);
  const present: Readonly<Record<PayoutDivergence, boolean>> = {
    duplicate_payment: receipts.some((receipt) => receipt.kind === "DUPLICATE_HELD"),
    paid_above_expected: own.some((receipt) => receipt.accumulatedCents > expectedOf(receipt)),
    receipt_without_settled_payment: !settled && own.length > 0,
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

export class PayoutReconciliationService {
  constructor(
    private readonly reader: PayoutReconciliationReader,
    private readonly reachOf: ReachResolver = resolveActorReach,
  ) {}

  async get(actor: PayoutActor, intentId: string) {
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    const facts = await this.reader.find(
      { tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) }, intentId,
    );
    if (!facts) throw new PayoutError(404, "not_found", "Payout resource was not found.");
    return toPayoutReconciliation(facts);
  }
}
