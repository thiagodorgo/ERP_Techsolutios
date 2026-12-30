import type { Prisma } from "@prisma/client";
import { moneyToCents } from "../charging/charge.validators.js";
import type { IntentAccount } from "../impound-payments/impound-payment.types.js";
import type { PayoutCreditBinding, PayoutCreditStore } from "./payout-settlement.service.js";

export class PrismaPayoutSettlementRepository implements PayoutCreditStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async readCharge({ tenantId, yardId, processId, intentId }: PayoutCreditBinding) {
    const charge = await this.tx.payoutCharge.findFirst({
      where: { tenant_id: tenantId, yard_id: yardId, process_id: processId, intent_id: intentId },
      select: {
        gross_amount: true,
        intent: { select: {
          currency: true, provider: true, payment_connection_id: true,
          payment_group_id: true, payment_group_connection_id: true,
          payment_ledgers: { where: { operation: { startsWith: "charge:" } },
            orderBy: { operation: "asc" }, select: { amount_cents: true } },
        } },
        allocations: { select: {
          id: true, kind: true, recipient_id: true, payment_account_ref: true, amount: true, status: true,
        } },
      },
    });
    if (!charge) return;
    const { intent } = charge;
    let account: IntentAccount;
    if (intent.payment_group_id && intent.payment_group_connection_id) {
      account = { scope: "group", groupId: intent.payment_group_id, groupConnectionId: intent.payment_group_connection_id };
    } else if (intent.payment_connection_id && !intent.payment_group_id && !intent.payment_group_connection_id) {
      account = { scope: "organization", connectionId: intent.payment_connection_id };
    } else {
      return;
    }
    return {
      // O esperado da baixa é o total cobrado no livro (serviço + margem + tarifa). Sem livro, o bruto do repasse.
      grossCents: charge.intent.payment_ledgers?.[0]?.amount_cents ?? moneyToCents(charge.gross_amount.toFixed(2)),
      currency: intent.currency,
      provider: intent.provider,
      account,
      allocations: charge.allocations.filter(part => part.kind !== "PLATFORM_MARGIN").map(part => ({
        id: part.id, recipientRef: part.recipient_id, accountRef: part.payment_account_ref,
        amountCents: moneyToCents(part.amount.toFixed(2)), status: part.status,
      })),
    };
  }

  async hasRecordedCredit(tenantId: string, allocationId: string | null, credit: Parameters<PayoutCreditStore["hasRecordedCredit"]>[2]) {
    // A new allocation needs an unused reference. Replay also checks the original allocation and date.
    const [row] = await this.tx.$queryRaw<Array<{ found: boolean }>>`
      SELECT TRUE AS found
      FROM payout_settlements
      WHERE tenant_id = ${tenantId}::uuid AND credit_ref = ${credit.creditRef}
        AND (${allocationId}::uuid IS NULL OR
          (allocation_id = ${allocationId}::uuid AND credited_at = ${new Date(credit.creditedAt)}))
    `;
    return row?.found === true;
  }

  async insertCredit(binding: PayoutCreditBinding, allocationId: string, credit: Parameters<PayoutCreditStore["insertCredit"]>[2]) {
    const affected = await this.tx.$executeRaw`
      INSERT INTO payout_settlements (tenant_id, allocation_id, receipt_id, credit_ref, credited_amount, credited_at)
      SELECT r.tenant_id, ${allocationId}::uuid, r.id, ${credit.creditRef},
        ${BigInt(credit.creditedCents)}::numeric / 100, ${new Date(credit.creditedAt)}
      FROM payout_obligation_receipts r
      WHERE r.tenant_id = ${binding.tenantId}::uuid AND r.yard_id = ${binding.yardId}::uuid
        AND r.process_id = ${binding.processId}::uuid AND r.channel = 'NEW'
        AND r.payment_ref = ${binding.paymentRef} AND r.kind = 'PRIMARY'
      ON CONFLICT (tenant_id, allocation_id) DO NOTHING
    `;
    if (affected !== 1) throw new Error("Payout credit could not be recorded for the primary receipt");
  }
}
