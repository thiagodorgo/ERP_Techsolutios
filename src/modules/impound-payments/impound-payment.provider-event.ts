// O consumidor confere o vínculo no índice antes de entregar dinheiro confirmado à unidade da baixa.

import type { Prisma } from "@prisma/client";
import type { LegacyObligationConfirmationPort } from "../payouts/payout-legacy-confirmation.port.js";
import { PrismaPayoutObligationRepository } from "../payouts/payout-obligation-prisma.repository.js";
import { PrismaPayoutSettlementRepository } from "../payouts/payout-settlement-prisma.repository.js";
import { settleConfirmedPayoutCredits } from "../payouts/payout-settlement.service.js";
import type {
  ImpoundReconcileOutcome,
  ImpoundSettlementPort,
  ResolvedImpoundPayment,
  TrustedImpoundPayment,
} from "./impound-payment.types.js";

/** A aplicação concreta (05b): o que grava no ledger e aplica financeiramente ao pátio. A chave de idempotência vem pronta. */
export type ImpoundSettlementApply = (
  input: TrustedImpoundPayment,
  opts: { readonly idempotencyKey: string },
) => Promise<ImpoundReconcileOutcome>;

export type ImpoundSettlementAdapterDeps = {
  /** Resolve `patio:<intentId>` de volta ao vínculo interno dono → intenção (o mesmo resolvedor do orquestrador). */
  readonly resolveReference: (ref: string) => Promise<ResolvedImpoundPayment | null>;
  /** A aplicação concreta (05b). Ausente = nada a aplicar: `pending_reconciliation` retomável. */
  readonly apply?: ImpoundSettlementApply;
  readonly applyAdjustment?: ImpoundSettlementApply;
  readonly reproject?: (input: TrustedImpoundPayment) => Promise<void>;
};

export function createImpoundSettlementAdapter(deps: ImpoundSettlementAdapterDeps): ImpoundSettlementPort {
  async function apply(input: TrustedImpoundPayment, consumer?: ImpoundSettlementApply): Promise<ImpoundReconcileOutcome> {
    if (!hasPositivePayment(input)) return "pending_reconciliation";
    // Revalida intenção e organização no índice do pátio antes de entregar o fato.
    const resolved = await deps.resolveReference(`patio:${input.intentId}`);
    if (resolved?.intentId !== input.intentId || resolved.tenantId !== input.tenantId) return "rejected";
    if (!consumer) return "pending_reconciliation";
    return consumer(input, { idempotencyKey: `${input.provider}:${input.externalEventId}` });
  }

  return {
    reconcileTrustedImpoundPayment: input => apply(input, deps.apply),
    reconcileTrustedImpoundPaymentAdjustment: input => apply(input, deps.applyAdjustment),
    ...(deps.reproject ? {
      async reprojectTrustedImpoundPayment(input: TrustedImpoundPayment) {
        if (!hasPositivePayment(input)) return;
        const resolved = await deps.resolveReference(`patio:${input.intentId}`);
        if (resolved?.intentId === input.intentId && resolved.tenantId === input.tenantId) {
          await deps.reproject?.(input);
        }
      },
    } : {}),
  };
}

function hasPositivePayment({ paidCents }: TrustedImpoundPayment): boolean {
  return paidCents !== undefined && Number.isSafeInteger(paidCents) && paidCents > 0;
}

export type ImpoundPayoutConfirmation = {
  payment: Parameters<typeof settleConfirmedPayoutCredits>[1];
  legacyChargePosition: Parameters<typeof settleConfirmedPayoutCredits>[2];
  legacyConfirmation: LegacyObligationConfirmationPort;
};

export type RecordImpoundPayoutCredits = (
  notice: TrustedImpoundPayment,
  binding: Parameters<typeof settleConfirmedPayoutCredits>[0],
  facts: ImpoundPayoutConfirmation,
  mode: "validate" | "record",
) => ReturnType<typeof settleConfirmedPayoutCredits>;

/** Passo da baixa 05b com fatos obtidos na fonte oficial de crédito individual. */
export function recordConfirmedImpoundPayoutCredits(
  tx: Prisma.TransactionClient,
  notice: TrustedImpoundPayment,
  binding: Parameters<typeof settleConfirmedPayoutCredits>[0],
  payment: Parameters<typeof settleConfirmedPayoutCredits>[1],
  legacyChargePosition: Parameters<typeof settleConfirmedPayoutCredits>[2],
  legacyConfirmation: LegacyObligationConfirmationPort,
  mode: "validate" | "record" = "record",
): ReturnType<typeof settleConfirmedPayoutCredits> {
  if (notice.tenantId !== binding.tenantId || notice.intentId !== binding.intentId ||
      notice.provider !== binding.provider || notice.stripeCharge?.chargeId !== binding.paymentRef ||
      notice.stripeCharge.adjustmentPending || notice.chargeStatus !== "paid" ||
      notice.paidCents !== payment.accumulatedCents) {
    return Promise.resolve({ status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
  }
  return settleConfirmedPayoutCredits(binding, payment, legacyChargePosition, {
    receipts: new PrismaPayoutObligationRepository(tx, binding.processId),
    credits: new PrismaPayoutSettlementRepository(tx),
    legacyConfirmation,
  }, mode);
}