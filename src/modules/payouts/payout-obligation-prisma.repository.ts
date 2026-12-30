import type { Prisma } from "@prisma/client";
import { PrismaImpoundPaymentRepository } from "../impound-payments/impound-payment-prisma.repository.js";
import { lockCanonicalObligation } from "./payout-obligation-lock.js";
import type {
  PayoutObligationPaymentSource,
  PayoutObligationReceipt,
  PayoutObligationRecipientCredit,
  PayoutObligationScope,
} from "./payout-obligation.types.js";
import type { PayoutObligationReceiptStore } from "./payout-settlement.service.js";

type ReceiptRow = {
  tenant_id: string;
  yard_id: string;
  obligation_key: string;
  channel: PayoutObligationPaymentSource["channel"];
  payment_ref: string;
  expected_cents: bigint;
  accumulated_cents: bigint;
  currency: string;
  confirmed_at: string;
  evidence_ref: string;
  recipient_credits: PayoutObligationRecipientCredit[];
  kind: PayoutObligationReceipt["kind"];
  case_status: "OPEN" | "RECOVERY_REQUIRED" | null;
};

/** Use the producer's tenant transaction for the lock, reads and both inserts. */
export class PrismaPayoutObligationRepository implements PayoutObligationReceiptStore {
  constructor(private readonly tx: Prisma.TransactionClient, private readonly processId: string) {}

  async lockObligation({ tenantId, yardId, obligationKey }: PayoutObligationScope): Promise<boolean> {
    await lockCanonicalObligation(this.tx, tenantId, obligationKey);
    const process = await new PrismaImpoundPaymentRepository(this.tx).lockProcess(tenantId, this.processId);
    return process?.yardId === yardId;
  }

  findBySource({ tenantId, channel, paymentRef }: PayoutObligationPaymentSource) {
    return this.find(tenantId, { channel, paymentRef });
  }

  findPrimary(tenantId: string, obligationKey: string) {
    return this.find(tenantId, { obligationKey });
  }

  private async find(tenantId: string, key: { channel: string; paymentRef: string } | { obligationKey: string }) {
    const rows = "obligationKey" in key
      ? await this.tx.$queryRaw<ReceiptRow[]>`
          SELECT r.*, NULL::text AS case_status
          FROM payout_obligation_receipts r
          WHERE r.tenant_id = ${tenantId}::uuid AND r.obligation_key = ${key.obligationKey}
            AND r.kind = 'PRIMARY'
        `
      : await this.tx.$queryRaw<ReceiptRow[]>`
          SELECT r.*, c.status AS case_status
          FROM payout_obligation_receipts r
          LEFT JOIN duplicate_payment_refund_cases c ON c.tenant_id = r.tenant_id AND c.receipt_id = r.id
          WHERE r.tenant_id = ${tenantId}::uuid AND r.process_id = ${this.processId}::uuid
            AND r.channel = ${key.channel} AND r.payment_ref = ${key.paymentRef}
        `;
    const row = rows[0];
    if (!row) return undefined;
    const facts = {
      tenantId: row.tenant_id,
      yardId: row.yard_id,
      obligationKey: row.obligation_key,
      channel: row.channel,
      paymentRef: row.payment_ref,
      expectedCents: Number(row.expected_cents),
      accumulatedCents: Number(row.accumulated_cents),
      currency: row.currency,
      confirmedAt: row.confirmed_at,
      evidenceRef: row.evidence_ref,
      recipientCredits: row.recipient_credits,
      state: "PAID" as const,
    };
    if (row.kind === "PRIMARY") return { ...facts, kind: row.kind } satisfies PayoutObligationReceipt;
    if (!row.case_status) throw new Error("Duplicate payout receipt has no refund case");
    return { ...facts, kind: row.kind, refundCase: { status: row.case_status } } satisfies PayoutObligationReceipt;
  }

  async save({ receipt, payout }: Parameters<PayoutObligationReceiptStore["save"]>[0]): Promise<void> {
    const [row] = await this.tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payout_obligation_receipts (
        tenant_id, yard_id, process_id, obligation_key, channel, payment_ref, kind, payout,
        expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
      ) VALUES (
        ${receipt.tenantId}::uuid, ${receipt.yardId}::uuid, ${this.processId}::uuid,
        ${receipt.obligationKey}, ${receipt.channel}, ${receipt.paymentRef}, ${receipt.kind}, ${payout},
        ${BigInt(receipt.expectedCents)}, ${BigInt(receipt.accumulatedCents)}, ${receipt.currency},
        ${receipt.confirmedAt}, ${receipt.evidenceRef}, ${JSON.stringify(receipt.recipientCredits)}::jsonb
      ) RETURNING id
    `;
    if (receipt.kind === "DUPLICATE_HELD") {
      await this.tx.$executeRaw`
        INSERT INTO duplicate_payment_refund_cases (tenant_id, receipt_id, status)
        VALUES (${receipt.tenantId}::uuid, ${row!.id}::uuid, ${receipt.refundCase.status})
      `;
    }
  }
}
