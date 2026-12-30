import type { Prisma } from "@prisma/client";

import { appendPayoutOutboxEventTx, cancelPayoutOutboxEventTx } from "./payout-outbox-prisma.repository.js";
import { PrismaPayoutHoldRepository } from "./payout-hold-prisma.repository.js";
import { PrismaPayoutRefundRepository } from "./payout-refund-prisma.repository.js";
import { PayoutError } from "./payout.types.js";

function roundRefundShare(refundCents: bigint, partCents: bigint, baseCents: bigint): bigint {
  return (refundCents * partCents + baseCents / 2n) / baseCents;
}

/** Splits a refund before payout dispatch using the hold and residual balances read under lock. */
export function splitRefundBeforePayoutRelease({
  holdRemainingCents,
  residualRemainingCents,
  refundCents,
}: {
  holdRemainingCents: bigint;
  residualRemainingCents: bigint;
  refundCents: bigint;
}) {
  const refundableCents = holdRemainingCents + residualRemainingCents;
  if (holdRemainingCents < 0n || residualRemainingCents < 0n ||
      refundCents <= 0n || refundCents > refundableCents) {
    throw new PayoutError(409, "invalid_refund_balance", "Estorno incompatível com o saldo reembolsável.");
  }

  const holdRefundCents = roundRefundShare(refundCents, holdRemainingCents, refundableCents);
  const residualRefundCents = refundCents - holdRefundCents;
  return {
    holdRefundCents,
    residualRefundCents,
    holdRemainingCents: holdRemainingCents - holdRefundCents,
    residualRemainingCents: residualRemainingCents - residualRefundCents,
  };
}

/**
 * Rateio do estorno antes da liberação (plano §2 "Rateio"): o centavo final fica na RESIDUAL.
 * Reusa o vetor monetário exato de T-17 (H=92,00/G=7,00/R=50,00 → 46,46/3,54).
 */
export function splitPayoutRefundProportional(holdCents: bigint, gestoraCents: bigint, refundCents: bigint) {
  const { holdRefundCents, residualRefundCents } = splitRefundBeforePayoutRelease({
    holdRemainingCents: holdCents,
    residualRemainingCents: gestoraCents,
    refundCents,
  });
  return { refundHold: holdRefundCents, refundGestora: residualRefundCents };
}

export type PayoutRefundPartInput =
  | { kind: "allocation"; allocationId: string; cents: bigint }
  | { kind: "hold"; holdId: string; cents: bigint };

export type PayoutRefundRequest = {
  readonly amountCents: bigint;
  readonly refundRef: string;
  readonly reason: string;
};

export type PayoutRefundResult =
  | { status: "CREATED"; refundId: string; outboxEventId: string; totalCents: bigint }
  | { status: "REPLAY"; refundId: string; totalCents: bigint };

/** Centavos inteiros, positivos, e soma das partes igual ao total (G3) — nunca float. */
export function sumPayoutRefundParts(parts: readonly PayoutRefundPartInput[]): bigint {
  if (parts.length === 0) throw new PayoutError(422, "invalid_refund", "Estorno sem partes.");
  let total = 0n;
  for (const part of parts) {
    if (part.cents <= 0n) throw new PayoutError(422, "invalid_refund", "Valor de estorno não é centavos inteiros positivos.");
    total += part.cents;
  }
  return total;
}

export async function requestPayoutRefundTx(
  tx: Prisma.TransactionClient,
  input: PayoutRefundRequest & {
    readonly tenantId: string;
    readonly chargeId: string;
    readonly yardIds: string[] | null;
    readonly occurredAt: Date;
  },
): Promise<PayoutRefundResult> {
  const { tenantId, chargeId, yardIds, amountCents, refundRef, reason, occurredAt } = input;
  const repo = new PrismaPayoutRefundRepository(tx);
  const charge = await repo.lockCharge(tenantId, chargeId, yardIds);
  if (!charge) throw new PayoutError(404, "not_found", "Payout resource was not found.");

  const existing = await repo.findHead(tenantId, chargeId, refundRef);
  if (existing) {
    if (existing.amountCents !== amountCents || existing.reason !== reason) {
      throw new PayoutError(409, "refund_request_conflict", "A solicitação de estorno já existe com outros dados.");
    }
    return { status: "REPLAY", refundId: existing.id, totalCents: existing.amountCents };
  }

  if (charge.payment_status !== "settled") {
    throw new PayoutError(409, "refund_not_settled", "O pagamento precisa estar quitado.");
  }

  const holds = await repo.readLockedHolds(tenantId, chargeId);
  if (holds.some((hold) => hold.release_exists)) {
    throw new PayoutError(409, "refund_requires_recovery", "O acerto do valor retido precisa ser conferido antes do estorno.");
  }
  const allocations = await repo.readLockedAllocations(tenantId, chargeId);
  if (allocations.some((allocation) => allocation.status !== "SETTLED")) {
    throw new PayoutError(409, "refund_unconfirmed_part", "Há valores de repasse sem crédito confirmado.");
  }

  const held = holds.filter((hold) => hold.status === "DUE" && hold.remaining_cents > 0n);
  if (held.length > 1) throw refundRequiresReview();
  const credited = allocations.filter((allocation) => allocation.remaining_cents > 0n);
  const availableCents = [...held, ...credited].reduce((sum, part) => sum + part.remaining_cents, 0n);
  if (amountCents <= 0n || amountCents > availableCents) {
    throw new PayoutError(409, "invalid_refund_balance", "Estorno incompatível com o saldo reembolsável.");
  }

  const parts: PayoutRefundPartInput[] = [
    ...held.map((hold) => ({ kind: "hold" as const, holdId: hold.id, cents: hold.remaining_cents })),
    ...credited.map((allocation) => ({ kind: "allocation" as const, allocationId: allocation.id, cents: allocation.remaining_cents })),
  ];
  if (amountCents < availableCents) {
    if (parts.length === 1) {
      parts[0] = { ...parts[0]!, cents: amountCents };
    } else {
      const residuals = allocations.filter((allocation) => allocation.kind === "RESIDUAL");
      const [residual] = residuals;
      if (residuals.length !== 1 || !residual || residual.remaining_cents < 0n ||
          credited.some((part) => part.kind === "RULE" && (!part.rule_version || part.rule_version <= 0))) {
        throw refundRequiresReview();
      }

      // Each settled allocation already embodies its historical rule version.
      // Its currently refundable balance and the locked hold determine the weights.
      const residualIndex = parts.findIndex((part) => part.kind === "allocation" && part.allocationId === residual.id);
      if (residualIndex >= 0) parts.splice(residualIndex, 1);
      let apportioned = 0n;
      for (const [index, part] of parts.entries()) {
        const cents = roundRefundShare(amountCents, part.cents, availableCents);
        parts[index] = { ...part, cents };
        apportioned += cents;
      }
      const closingCents = amountCents - apportioned;
      if (closingCents < 0n || closingCents > residual.remaining_cents) throw refundRequiresReview();
      parts.push({ kind: "allocation", allocationId: residual.id, cents: closingCents });
    }
  }
  return createPayoutRefundTx(tx, {
    tenantId, chargeId, intentId: charge.intent_id, processId: charge.process_id,
    refundRef, reason, target: charge.provider, occurredAt,
    parts: parts.filter((part) => part.cents > 0n),
  });
}

function refundRequiresReview() {
  return new PayoutError(409, "refund_requires_review", "O estorno destas partes precisa de conferência.");
}

/**
 * Estorno por parte, tudo-ou-nada (G3/G4): cabeça idempotente (tenant + cobrança + referência
 * externa) e TODAS as partes na mesma transação; o trigger deferido de completude exige
 * soma exata no COMMIT e o teto impede estornar mais que o liquidado/retido. A linha de
 * outbox `refund` nasce PENDING na MESMA transação. Reenvio com a mesma chave não repete.
 */
export async function createPayoutRefundTx(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly chargeId: string;
    readonly intentId: string;
    readonly processId: string;
    readonly refundRef: string;
    readonly reason: string;
    readonly target: string;
    readonly idempotencyKey?: string;
    readonly occurredAt: Date;
    readonly parts: readonly PayoutRefundPartInput[];
  },
): Promise<PayoutRefundResult> {
  const repo = new PrismaPayoutRefundRepository(tx);
  const holdRepo = new PrismaPayoutHoldRepository(tx);
  const totalCents = sumPayoutRefundParts(input.parts);
  const existing = await repo.findHead(input.tenantId, input.chargeId, input.refundRef);
  if (existing) return { status: "REPLAY", refundId: existing.id, totalCents: existing.amountCents };
  const head = await repo.createHead({
    tenantId: input.tenantId, chargeId: input.chargeId, intentId: input.intentId, processId: input.processId,
    refundRef: input.refundRef, amountCents: totalCents, reason: input.reason,
  });
  for (const part of input.parts) {
    if (part.kind === "allocation") {
      await repo.createPart({ tenantId: input.tenantId, refundId: head.id, allocationId: part.allocationId, amountCents: part.cents });
    } else {
      // G1: estorno antes do despacho reduz o retido na MESMA transação. A trava FOR UPDATE
      // serializa release×estorno; no zero o gatilho de ciclo de vida move para CANCELLED.
      const hold = await holdRepo.lockHold(input.tenantId, part.holdId);
      if (!hold || hold.chargeId !== input.chargeId || hold.status !== "DUE" || part.cents > hold.remainingCents) {
        throw new PayoutError(409, "invalid_refund_balance", "Estorno incompatível com o saldo retido.");
      }
      const release = await holdRepo.findReleaseEvent(input.tenantId, part.holdId);
      if (release) {
        if (release.status !== "PENDING") {
          throw new PayoutError(409, "refund_requires_recovery", "O acerto exige conferência antes do estorno.");
        }
        if (!await cancelPayoutOutboxEventTx(tx, input.tenantId, release.event_id) ||
            !await holdRepo.cancelRelease(input.tenantId, part.holdId, release.event_id, input.occurredAt)) {
          throw new PayoutError(409, "refund_requires_recovery", "O acerto mudou durante o pedido de estorno.");
        }
      }
      await repo.createHoldPart({ tenantId: input.tenantId, refundId: head.id, holdId: part.holdId, amountCents: part.cents });
      await holdRepo.reduceHoldForRefund(input.tenantId, part.holdId, part.cents);
    }
  }
  const outboxEventId = await appendPayoutOutboxEventTx(tx, {
    tenantId: input.tenantId, aggregateType: "refund", aggregateId: head.id, eventType: "refund",
    target: input.target, idempotencyKey: input.idempotencyKey ?? `refund:${head.id}`, occurredAt: input.occurredAt,
    payload: { refundId: head.id, chargeId: input.chargeId, refundRef: input.refundRef, totalCents: totalCents.toString(), reason: input.reason },
  });
  return { status: "CREATED", refundId: head.id, outboxEventId, totalCents };
}
