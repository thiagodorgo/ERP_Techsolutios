import type { readOnlineIntentFacts } from "./impound-payment.online-apply.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";
import { maskPayerDocument } from "./impound-payment.validators.js";

// B-PATIO-REC-01 (v3 §6.1, P-REC-8, §2.8; emenda X-56, §3.1 F3) — ALLOWLIST. A resposta é construída campo a campo, nunca
// por espalhamento da linha: fora ficam `tenantId`, o id externo da cobrança, os ids de conexão e de grupo e qualquer
// segredo. O documento do pagador sai mascarado (Q5). `accountScope` diz só "do grupo" ou "da organização".

export type ImpoundPaymentIntentDto = {
  readonly id: string;
  readonly status: string;
  readonly cancelReason: string | null;
  readonly currency: string;
  readonly amountCents: number;
  readonly amountLabel: string;
  readonly paidCents: number;
  readonly appliedCents: number;
  readonly heldCents: number;
  readonly heldReason: string | null;
  readonly refundedCents: number;
  readonly methods: readonly string[];
  readonly payerName: string;
  readonly payerDocument: string;
  readonly accountScope: "group" | "organization";
  readonly payUrl: string | null;
  readonly pixCopyPaste: string | null;
  readonly boletoLine: string | null;
  readonly boletoUrl: string | null;
  readonly expiresAt: string;
  readonly settledAt: string | null;
  readonly reversedAt: string | null;
  readonly createdAt: string;
};

export function toImpoundPaymentIntentDto(intent: ImpoundPaymentIntent): ImpoundPaymentIntentDto {
  const cancellingCheckout = intent.provider === "stripe" && intent.cancelReason === "cancel" &&
    (intent.status === "cancel_requested" || intent.status === "cancelled");
  return {
    id: intent.id,
    status: intent.status,
    cancelReason: intent.cancelReason ?? null,
    currency: intent.currency,
    amountCents: intent.amountCents,
    amountLabel: formatBrl(intent.amountCents),
    paidCents: intent.paidCents,
    appliedCents: intent.appliedCents,
    heldCents: intent.heldCents,
    heldReason: intent.heldReason ?? null,
    refundedCents: intent.refundedCents,
    methods: [...intent.methods],
    payerName: intent.payerName,
    payerDocument: maskPayerDocument(intent.payerDocument),
    accountScope: intent.account.scope,
    payUrl: cancellingCheckout ? null : intent.payUrl ?? null,
    pixCopyPaste: cancellingCheckout ? null : intent.pixCopyPaste ?? null,
    boletoLine: cancellingCheckout ? null : intent.boletoLine ?? null,
    boletoUrl: cancellingCheckout ? null : intent.boletoUrl ?? null,
    expiresAt: intent.expiresAt.toISOString(),
    settledAt: intent.settledAt?.toISOString() ?? null,
    reversedAt: intent.reversedAt?.toISOString() ?? null,
    createdAt: intent.createdAt.toISOString(),
  };
}

// "R$ 1.234,56" — centavos inteiros, sem float nem dependência de locale do runtime.
export function formatBrl(cents: number): string {
  const absolute = Math.abs(cents);
  const reais = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}R$ ${reais},${fraction}`;
}

type OnlineFacts = Awaited<ReturnType<typeof readOnlineIntentFacts>>;

export function toOnlineFactsDto(facts: OnlineFacts) {
  return facts.map(({ receipt, events, availability }) => {
    const free = new Map(availability.map(row => [row.event.id, row.availableCents]));
    const reason = receipt.isDuplicate ? "duplicate_payment" : receipt.heldReason ?? null;
    return {
      id: receipt.id,
      heldCents: receipt.heldCents,
      reason,
      pendingCode: receipt.pendingCode,
      occurredAt: receipt.providerPaidAt.toISOString(),
      movements: [...events].sort((a, b) => +a.occurredAt - +b.occurredAt || a.id.localeCompare(b.id)).map(event => ({
        id: event.id,
        kind: event.kind,
        occurred_at: event.occurredAt.toISOString(),
        posting_date: event.state === "posted" ? event.postingDate : null,
        serviceCents: event.state === "observed" ? null : event.serviceCents,
        balanceCents: free.get(event.id) ?? 0,
        reason: reason ?? (event.kind === "refund" ? "refund" : null),
        pendingCode: event.state === "observed" ? receipt.pendingCode : null,
      })),
    };
  });
}

export function toHeldPaymentDto({ intent, plate, facts }: { intent: ImpoundPaymentIntent; plate: string | null; facts: OnlineFacts }) {
  const dates = facts.filter(({ receipt }) => receipt.heldCents > 0).map(({ receipt }) => receipt.providerPaidAt).sort((left, right) => +left - +right);
  return {
    id: intent.id, processId: intent.processId, plate, heldCents: intent.heldCents,
    reason: intent.heldReason ?? null, paidAt: dates[0]?.toISOString() ?? null, facts: toOnlineFactsDto(facts),
  };
}
