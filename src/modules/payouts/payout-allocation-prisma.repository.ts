import type { Prisma } from "@prisma/client";

import { centsToMoney as canonicalCentsToMoney } from "../charging/charge.validators.js";
import type { PayoutAllocationRepository, ReservePayoutPlanInput } from "./payout-allocation.repository.js";
import { isEligiblePayoutDestination, type PayoutDestinationCandidate } from "./payout-allocation.types.js";

type Destination = PayoutDestinationCandidate & { readonly id: string };

export class PrismaPayoutAllocationRepository implements PayoutAllocationRepository {
  async reservePlan(tx: Prisma.TransactionClient, input: ReservePayoutPlanInput): Promise<string> {
    const { tenantId, intentId, processId, yardId, yardActive, rule, plan } = input;

    // Match the payment flow's process-before-intent lock order. Read the existing charge
    // in a separate statement so a waiter sees the preceding reservation after it commits.
    const [intent] = await tx.$queryRaw<Array<{ created_at: Date; yard_id: string }>>`
      WITH locked_process AS MATERIALIZED (
        SELECT id, yard_id FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        FOR SHARE
      )
      SELECT date_trunc('milliseconds', i.created_at) AS created_at, p.yard_id
      FROM impound_payment_intents i
      JOIN locked_process p ON p.id = i.process_id
      WHERE i.tenant_id = ${tenantId}::uuid AND i.id = ${intentId}::uuid
      FOR UPDATE OF i
    `;
    if (!intent) throw new Error("payout_intent_not_found");

    const existing = await tx.payoutCharge.findUnique({
      where: { tenant_id_intent_id: { tenant_id: tenantId, intent_id: intentId } },
      select: { id: true },
    });
    if (existing) return existing.id;
    if (intent.yard_id !== yardId) throw new Error("payout_intent_yard_mismatch");

    const needsPlatform = plan.platformMarginCents > 0n;
    const destinations = await tx.$queryRaw<Destination[]>`
      SELECT id, kind, status, payment_account_ref AS "paymentAccountRef",
             account_confirmed_at IS NOT NULL AS "accountConfirmed"
      FROM payout_recipients
      WHERE tenant_id = ${tenantId}::uuid
        AND (kind = 'ORGANIZATION' OR (kind = 'PLATFORM' AND ${needsPlatform}))
      ORDER BY id
      FOR SHARE
    `;
    const eligible = destinations.filter(isEligiblePayoutDestination);
    const organization = eligible.find(({ kind }) => kind === "ORGANIZATION");
    if (!organization) throw new Error("organization_recipient_required");
    const platform = eligible.find(({ kind }) => kind === "PLATFORM");
    if (needsPlatform && !platform) throw new Error("platform_recipient_required");

    const charge = await tx.payoutCharge.create({
      data: {
        tenant_id: tenantId,
        intent_id: intentId,
        process_id: processId,
        yard_id: yardId,
        yard_active: yardActive,
        rule_business_at: intent.created_at,
        rule_id: rule?.id ?? null,
        profile_id: rule?.profileId ?? null,
        status: plan.status,
        service_due_amount: centsToMoney(plan.serviceDueCents),
        platform_margin_amount: centsToMoney(plan.platformMarginCents),
        gross_amount: centsToMoney(plan.grossCents),
        gateway_fee_amount: centsToMoney(plan.gatewayFeeCents),
        tax_invoice_amount: centsToMoney(plan.invoiceTaxCents),
        tax_municipal_amount: centsToMoney(plan.municipalTaxCents),
        distributable_base_amount: centsToMoney(plan.distributableBaseCents),
      },
      select: { id: true },
    });

    const chargeKey = { tenant_id: tenantId, charge_id: charge.id, intent_id: intentId, process_id: processId };
    if (plan.allocations.length > 0) {
      await tx.payoutAllocation.createMany({
        data: plan.allocations.map((allocation) => {
          const destination = allocation.kind === "RESIDUAL" ? organization : platform;
          const recipientId = allocation.kind === "RULE" ? allocation.recipientId : destination?.id;
          const paymentAccountRef = allocation.kind === "RULE" ? allocation.paymentAccountRef : destination?.paymentAccountRef;
          if (!recipientId || (allocation.kind !== "PLATFORM_MARGIN" && !paymentAccountRef?.trim())) {
            throw new Error("payout_allocation_destination_missing");
          }

          return {
            ...chargeKey,
            kind: allocation.kind,
            recipient_id: recipientId,
            payment_account_ref: paymentAccountRef,
            rule_id: allocation.ruleId,
            rule_version: allocation.ruleVersion,
            profile_id: allocation.profileId,
            profile_version: allocation.profileVersion,
            rate: allocation.rate,
            amount: centsToMoney(allocation.amountCents),
            status: allocation.status,
          };
        }),
      });
    }
    // A zero-valued hold is a calculation result with no balance to reserve.
    const holds = plan.holds.filter(({ amountCents }) => amountCents !== 0n);
    if (holds.length > 0) {
      await tx.payoutHold.createMany({
        data: holds.map((hold) => ({
          ...chargeKey,
          due_recipient_id: hold.dueRecipientId,
          reason: hold.reason,
          status: hold.status,
          amount: centsToMoney(hold.amountCents),
          remaining_amount: centsToMoney(hold.remainingCents),
        })),
      });
    }
    return charge.id;
  }
}

function centsToMoney(cents: bigint): string {
  if (cents > BigInt(Number.MAX_SAFE_INTEGER) || cents < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error("money_out_of_range");
  }
  return canonicalCentsToMoney(Number(cents));
}
