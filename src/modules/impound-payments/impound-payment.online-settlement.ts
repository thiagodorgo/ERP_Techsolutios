import type {
  CancelReason,
  HeldReason,
  IntentStatus,
  OnlinePaymentReceiptContribution,
  OnlineServiceBalances,
} from "./impound-payment.types.js";

type SettlementLedger = Readonly<{ amountCents: number; serviceDueCents: number }>;

export type OnlinePostingResolution =
  | Readonly<{ kind: "open"; postingDate: string; competencia: string }>
  | Readonly<{ kind: "no_open_day" }>;

export type OnlineSettlementInput = Readonly<{
  ledger: SettlementLedger;
  grossCents: number;
  dueCents: number;
  occurredAt: Date;
  resolved: OnlinePostingResolution;
  status: IntentStatus;
  cancelReason?: CancelReason | undefined;
  previousFact?: OnlinePaymentReceiptContribution | undefined;
  /** Totais dos demais fatos, sem a contribuição de previousFact. */
  otherBalances: OnlineServiceBalances;
  /** Já existe outra cobrança confirmada, inclusive se foi devolvida integralmente. */
  hasOtherCharge?: boolean;
  yardAccountAvailable: boolean;
  settlementAllowed: boolean;
  retryPending?: boolean;
  /** A conciliação de devolução/disputa é dona do efeito e precede a baixa ordinária. */
  providerAdjustmentPending?: boolean;
}>;

type SettlementAct = "M1" | "M3" | "M4";

export type OnlineSettlementDecision = OnlineServiceBalances & Readonly<{
  kind: "replay" | "record" | "provider_adjustment";
  status: IntentStatus;
  fact: OnlinePaymentReceiptContribution | undefined;
  settles: boolean;
  act: SettlementAct | undefined;
  occurredAt: Date;
  resolved: OnlinePostingResolution;
}>;

const afterCancellation = {
  cancel: "paid_after_cancel",
  expire: "paid_after_expire",
  manual_settlement: "paid_after_manual_settlement",
  due_changed: "paid_after_cancel",
  sibling_funds_held: "paid_after_cancel",
  connection_retired: "paid_after_cancel",
} as const satisfies Record<CancelReason, HeldReason>;

function assertCents(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Expected non-negative integer cents");
}

export function toServiceCents(ledger: SettlementLedger, grossCents: number): number {
  assertCents(grossCents);
  assertCents(ledger.amountCents);
  assertCents(ledger.serviceDueCents);
  if (grossCents < ledger.amountCents) return grossCents;
  const serviceCents = ledger.serviceDueCents + (grossCents - ledger.amountCents);
  assertCents(serviceCents);
  return serviceCents;
}

export function decideOnlineSettlement(input: OnlineSettlementInput): OnlineSettlementDecision {
  const { otherBalances, previousFact, resolved, status } = input;
  const grossCents = Math.max(input.grossCents, previousFact?.grossCents ?? 0);
  const isDuplicate = previousFact?.isDuplicate ?? Boolean(input.hasOtherCharge);
  const previousServiceCents = previousFact?.paidCents ?? 0;

  function result(
    kind: OnlineSettlementDecision["kind"],
    nextStatus: IntentStatus,
    fact: OnlineSettlementDecision["fact"],
    act?: SettlementAct,
  ): OnlineSettlementDecision {
    const paidCents = otherBalances.paidCents + (fact?.paidCents ?? 0);
    const appliedCents = otherBalances.appliedCents + (fact?.appliedCents ?? 0);
    const heldCents = otherBalances.heldCents + (fact?.heldCents ?? 0);
    const refundedCents = otherBalances.refundedCents + (fact?.refundedCents ?? 0);
    assertCents(paidCents);
    // O motivo do principal com saldo tem precedência sobre o de qualquer duplicado.
    const heldReason = !fact?.isDuplicate
      ? fact?.heldReason ?? otherBalances.heldReason
      : otherBalances.heldReason ?? fact.heldReason;
    return {
      kind, status: nextStatus, fact, appliedCents, heldCents, refundedCents, paidCents, heldReason,
      settles: act !== undefined, act, occurredAt: input.occurredAt, resolved,
    };
  }

  assertCents(input.grossCents);
  assertCents(input.dueCents);

  if (input.providerAdjustmentPending) return result("provider_adjustment", status, previousFact);

  // 1. O bruto acumulado não retrocede. Pendência explícita pode exigir nova avaliação.
  if (input.grossCents <= (previousFact?.grossCents ?? 0) && !input.retryPending) {
    return result("replay", status, previousFact);
  }
  if (grossCents === 0) return result("replay", status, previousFact);

  const serviceCents = toServiceCents(input.ledger, grossCents);
  const refundedCents = previousFact?.refundedCents ?? 0;
  if (serviceCents <= refundedCents && refundedCents > 0) {
    return result("provider_adjustment", status, previousFact);
  }

  function replace(
    nextStatus: IntentStatus,
    appliedCents: number,
    heldReason?: HeldReason,
    act?: SettlementAct,
    heldCents = serviceCents - appliedCents - refundedCents,
  ): OnlineSettlementDecision {
    return result("record", nextStatus, {
      grossCents, isDuplicate, paidCents: serviceCents, appliedCents, heldCents, refundedCents,
      heldReason: heldCents > 0 ? heldReason : undefined,
    }, act);
  }

  // 2. Pagamento tardio sempre fica retido. A identidade do duplicado também é preservada.
  if (status === "cancel_requested") return replace("funds_held", 0, afterCancellation[input.cancelReason ?? "cancel"]);
  if (status === "cancelled") return replace("funds_held", 0, "paid_after_cancel");
  if (status === "expired") return replace("funds_held", 0, "paid_after_expire");
  if (status === "reversed") return replace("funds_held", 0, "paid_after_reversal");

  // 3–4. Uma cobrança duplicada é reservada para devolução, mesmo se completar o bruto do livro.
  if (isDuplicate) return replace(status === "pending" ? "funds_held" : status, 0, "duplicate_payment");

  // Um incremento na mesma cobrança já quitada retém só a diferença, sem reaplicar a dívida.
  if (status === "settled" && previousFact) {
    const delta = serviceCents - previousServiceCents;
    return replace(status, previousFact.appliedCents, "overpayment", undefined, previousFact.heldCents + delta);
  }
  if (status === "disputed") return replace(status, 0, previousFact?.heldReason ?? "chargeback_disputed");

  // Outros motivos do principal passam pela E8 ou pela conciliação, não pelo M4.
  const previousReason = previousFact?.heldReason;
  if (status === "funds_held" && previousReason && previousReason !== "amount_short") {
    return replace(status, 0, previousReason);
  }

  // 5–10. A ordem é regra de negócio. O calendário chega já resolvido.
  if (grossCents < input.ledger.amountCents) return replace("funds_held", 0, "amount_short");
  if (input.dueCents === 0) return replace("funds_held", 0, "paid_after_manual_settlement");
  if (input.dueCents > input.ledger.serviceDueCents || input.dueCents > serviceCents - refundedCents) {
    return replace("funds_held", 0, "amount_short");
  }
  if (!input.yardAccountAvailable) return replace("funds_held", 0, "yard_account_unavailable");
  if (resolved.kind === "no_open_day") return replace("funds_held", 0, "period_closed");
  if (!input.settlementAllowed) return replace("funds_held", 0, "settlement_blocked");

  // 11. M4 exige que esta mesma cobrança seja o principal anteriormente retido por valor a menor.
  if (status === "funds_held" && previousReason !== "amount_short") {
    return replace(status, 0, "reversal_remainder");
  }
  const act = status === "funds_held" ? "M4" : serviceCents - refundedCents > input.dueCents ? "M3" : "M1";
  return replace("settled", input.dueCents, "overpayment", act);
}
