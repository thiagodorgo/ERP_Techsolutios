import { Prisma, type ImpoundPaymentReceipt, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { PaymentProviderPort } from "../subscription-billing/providers/payment/payment-provider.port.js";
import { BillingHttpError } from "../subscription-billing/providers/http/billing-errors.js";
import { PrismaImpoundPaymentRepository } from "../impound-payments/impound-payment-prisma.repository.js";
import type { TrustedImpoundPayment } from "../impound-payments/impound-payment.types.js";
import type { ImpoundPayoutConfirmation } from "../impound-payments/impound-payment.provider-event.js";
import type { LegacyObligationConfirmationPort } from "./payout-legacy-confirmation.port.js";
import { PrismaPayoutObligationRepository } from "./payout-obligation-prisma.repository.js";
import type { NewObligationPaymentConfirmation, PayoutObligationReceipt, PayoutObligationReceiptDecision } from "./payout-obligation.types.js";
import { persistPayoutObligationReceipt } from "./payout-settlement.service.js";
import { PayoutError } from "./payout.types.js";
import { PAYOUT_DISPATCH_NEEDS_REVIEW } from "./payout-outbox.types.js";
import type { PayoutLedgerReach } from "./payout-ledger.types.js";
import type { PayoutReceiptFact, PayoutReconciliationFacts, PayoutReconciliationReader, PayoutReconciliationWriteBody } from "./payout-reconciliation.service.js";

export type PayoutReconciliationTarget = {
  readonly processId: string;
  readonly yardId: string;
  readonly currency: string;
  readonly provider: string;
  readonly expectedCents: number | null;
};

type ChargeRecord = {
  id: string; process_id: string; settled: boolean; settled_at: Date | null; gross_cents: bigint;
  payment_ref: string | null; books: { paymentRef: string | null; amountCents: string }[];
  parts: number; settled_parts: number; amount_cents: bigint; credited_cents: bigint; retained_cents: bigint;
  dispatch_needs_review: boolean;
};
type ReceiptRecord = {
  own_payment: boolean; channel: PayoutReceiptFact["channel"]; kind: PayoutReceiptFact["kind"];
  expected_cents: bigint; accumulated_cents: bigint; confirmed_at: string; refund_case: PayoutReceiptFact["refundCase"];
};

const cents = (expression: Prisma.Sql) => Prisma.sql`(COALESCE(${expression}, 0) * 100)::bigint`;

/** A tarifa é a do livro vinculado à cobrança, nunca a do primeiro meio na ordem alfabética. */
function expectedPayoutCents(charge: ChargeRecord): bigint {
  if (charge.books.length === 0) return charge.gross_cents;
  const bound = charge.books.filter(book => book.paymentRef !== null && book.paymentRef === charge.payment_ref);
  if (bound.length === 1) return BigInt(bound[0]!.amountCents);
  // Antes do envio, um único retrato sem referência ainda permite mostrar o total previsto.
  if (charge.books.length === 1 && charge.books[0]!.paymentRef === null) return BigInt(charge.books[0]!.amountCents);
  throw new PayoutError(409, "payout_book_unresolved", "O livro do pagamento precisa de conferência.");
}

export class RlsPrismaPayoutReconciliationReader implements PayoutReconciliationReader {
  constructor(private readonly client: PrismaClient) {}

  async find(reach: PayoutLedgerReach, intentId: string): Promise<PayoutReconciliationFacts | null> {
    const tenantId = Prisma.sql`${reach.tenantId}::uuid`;
    const yards = reach.yardIds === undefined ? Prisma.empty : Prisma.sql`AND c."yard_id"::text = ANY(${[...reach.yardIds]}::text[])`;
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const [charge] = await tx.$queryRaw<ChargeRecord[]>(Prisma.sql`
        SELECT c."id", c."process_id", i."status" = 'settled' AND i."settled_at" IS NOT NULL AS "settled", i."settled_at",
               ${cents(Prisma.sql`c."gross_amount"`)} AS "gross_cents", i."external_charge_id" AS "payment_ref",
               COALESCE(ledger."books", '[]'::jsonb) AS "books",
               part."parts", part."settled_parts", part."amount_cents", part."credited_cents", held."retained_cents",
               EXISTS (
                 SELECT 1 FROM payout_outbox_events e
                 JOIN payout_refunds f ON f.tenant_id = e.tenant_id AND f.id = e.aggregate_id
                 WHERE e.tenant_id = c.tenant_id AND f.charge_id = c.id AND e.event_type = 'refund'
                   AND e.status = 'PENDING' AND e.last_error = ${PAYOUT_DISPATCH_NEEDS_REVIEW}
                 UNION ALL
                 SELECT 1 FROM payout_outbox_events e
                 JOIN payout_hold_releases r ON r.tenant_id = e.tenant_id AND r.outbox_event_id = e.id
                 JOIN payout_holds h ON h.tenant_id = r.tenant_id AND h.id = r.hold_id
                 WHERE e.tenant_id = c.tenant_id AND h.charge_id = c.id AND e.event_type = 'hold_release'
                   AND e.status = 'PENDING' AND e.last_error = ${PAYOUT_DISPATCH_NEEDS_REVIEW}
               ) AS dispatch_needs_review
        FROM "payout_charges" c
        JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('paymentRef', l."provider_charge_id", 'amountCents', l."amount_cents"::text)) AS "books"
          FROM "impound_payment_ledgers" l
          WHERE l."tenant_id" = c."tenant_id" AND l."yard_id" = c."yard_id" AND l."intent_id" = c."intent_id"
            AND l."operation" LIKE 'charge:%'
        ) ledger ON true
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS "parts", (count(*) FILTER (WHERE a."status" = 'SETTLED'))::int AS "settled_parts",
                 ${cents(Prisma.sql`SUM(a."amount")`)} AS "amount_cents", ${cents(Prisma.sql`SUM(s."credited_amount")`)} AS "credited_cents"
          FROM "payout_allocations" a
          LEFT JOIN "payout_settlements" s ON s."tenant_id" = a."tenant_id" AND s."allocation_id" = a."id"
          WHERE a."tenant_id" = c."tenant_id" AND a."charge_id" = c."id" AND a."kind" <> 'PLATFORM_MARGIN'
            AND a."status" NOT IN ('CANCELLED', 'REVERSED') AND a."amount" > 0
        ) part
        CROSS JOIN LATERAL (
          SELECT ${cents(Prisma.sql`SUM(h."remaining_amount")`)} AS "retained_cents" FROM "payout_holds" h
          WHERE h."tenant_id" = c."tenant_id" AND h."charge_id" = c."id" AND h."status" = 'DUE'
        ) held
        WHERE c."tenant_id" = ${tenantId} AND c."intent_id" = ${intentId}::uuid ${yards}`);
      if (!charge) return null;
      const grossCents = expectedPayoutCents(charge);
      // O recibo do pagamento tem a mesma referência da cobrança recebida; o outro da mesma obrigação entra pela chave.
      const receipts = await tx.$queryRaw<ReceiptRecord[]>(Prisma.sql`
        WITH own AS (
          SELECT r."id", r."obligation_key" FROM "payout_obligation_receipts" r
          JOIN "impound_payment_receipts" p ON p."tenant_id" = r."tenant_id" AND p."external_charge_id" = r."payment_ref"
          WHERE r."tenant_id" = ${tenantId} AND r."process_id" = ${charge.process_id}::uuid AND r."channel" = 'NEW'
            AND p."intent_id" = ${intentId}::uuid
        )
        SELECT EXISTS (SELECT 1 FROM own WHERE own."id" = r."id") AS "own_payment", r."channel", r."kind",
               r."expected_cents", r."accumulated_cents", r."confirmed_at", d."status" AS "refund_case"
        FROM "payout_obligation_receipts" r
        LEFT JOIN "duplicate_payment_refund_cases" d ON d."tenant_id" = r."tenant_id" AND d."receipt_id" = r."id"
        WHERE r."tenant_id" = ${tenantId} AND r."process_id" = ${charge.process_id}::uuid
          AND r."obligation_key" IN (SELECT "obligation_key" FROM own)
        ORDER BY r."kind" DESC, r."confirmed_at"::timestamptz, r."id"`);
      return {
        intentId, payoutId: charge.id, settled: charge.settled, paidAt: charge.settled_at, grossCents,
        hasBook: charge.books.length > 0,
        parts: { total: charge.parts, settled: charge.settled_parts, amountCents: charge.amount_cents, creditedCents: charge.credited_cents },
        retainedCents: charge.retained_cents,
        dispatchNeedsReview: charge.dispatch_needs_review,
        receipts: receipts.map((row) => ({
          ownPayment: row.own_payment, channel: row.channel, kind: row.kind, expectedCents: row.expected_cents,
          accumulatedCents: row.accumulated_cents, confirmedAt: row.confirmed_at, refundCase: row.refund_case,
        })),
      };
    });
  }
}

/** Porta vazia da confirmação antiga: sem canal real, o canal LEGACY permanece em conferência. */
export const noopLegacyObligationConfirmation: LegacyObligationConfirmationPort = {
  async findBySource() {
    return undefined;
  },
};

/** A consulta do provedor acontece fora da transação, usando apenas os vínculos já gravados. */
export async function observeRecordedPayout(
  port: Pick<PaymentProviderPort, "observePatioPayment"> | undefined,
  intentId: string,
  target: PayoutReconciliationTarget,
  payment: Pick<ImpoundPaymentReceipt, "provider_payment_intent_id" | "external_charge_id" | "gross_cents" | "provider_paid_at">,
  receipt: PayoutObligationReceipt,
): Promise<PayoutReconciliationWriteBody | null> {
  if (!port?.observePatioPayment || target.expectedCents === null) return null;
  if (payment.external_charge_id !== receipt.paymentRef || receipt.currency !== target.currency ||
      Number(payment.gross_cents) !== receipt.accumulatedCents ||
      payment.provider_paid_at.getTime() !== Date.parse(receipt.confirmedAt)) return null;
  let observed;
  try {
    observed = await port.observePatioPayment({
      resourceId: payment.provider_payment_intent_id,
      externalReference: `patio:${intentId}`,
      providerIntentId: payment.provider_payment_intent_id,
      providerChargeId: payment.external_charge_id,
    }, receipt.evidenceRef);
  } catch (error) {
    if (error instanceof BillingHttpError) return null;
    throw error;
  }
  if (observed.status !== "confirmed" || observed.charge.disputed || (observed.charge.refundedCents ?? 0) > 0) return null;
  if (observed.charge.paidCents !== receipt.accumulatedCents ||
      Date.parse(observed.charge.paidAt ?? "") !== Date.parse(receipt.confirmedAt) || receipt.expectedCents !== target.expectedCents) {
    throw new PayoutError(422, "unverified_return", "Official return could not be verified.");
  }

  return {
    provider: target.provider, currency: receipt.currency, state: "PAID",
    expectedCents: target.expectedCents, accumulatedCents: observed.charge.paidCents,
    paymentRef: receipt.paymentRef, obligationKey: receipt.obligationKey, evidenceRef: observed.event.eventId,
    confirmedAt: receipt.confirmedAt, recipientCredits: receipt.recipientCredits,
  };
}

/**
 * Escrita da F3: o retorno oficial à mão converte o pagamento aprovado e chama o MESMO
 * produtor idempotente que o webhook usa (persistPayoutObligationReceipt), dentro da
 * transação de tenant. Nenhuma mutação fora da porta; nada de rede aqui.
 */
export class RlsPrismaPayoutReconciliationWriter {
  constructor(
    private readonly client: PrismaClient,
    private readonly legacyConfirmation: LegacyObligationConfirmationPort = noopLegacyObligationConfirmation,
  ) {}

  async findCharge(reach: PayoutLedgerReach, intentId: string): Promise<PayoutReconciliationTarget | null> {
    const yards = reach.yardIds === undefined ? Prisma.empty : Prisma.sql`AND c."yard_id"::text = ANY(${[...reach.yardIds]}::text[])`;
    // N1: a leitura sobre payout_charges/impound_payment_intents (FORCE RLS) precisa do GUC de
    // tenant — sem withTenantRls o papel NOBYPASSRLS devolve zero linhas e a rota responderia 404.
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{
        process_id: string; yard_id: string; currency: string; provider: string; expected_cents: bigint | null;
      }>>(Prisma.sql`
        SELECT c."process_id", c."yard_id", i."currency", i."provider",
               CASE WHEN ledger."ledger_count" = 0 THEN ${cents(Prisma.sql`c."gross_amount"`)}
                    WHEN ledger."bound_count" = 1 THEN ledger."amount_cents"
               END AS "expected_cents"
        FROM "payout_charges" c
        JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
        LEFT JOIN LATERAL (
          SELECT count(*) AS "ledger_count",
                 count(*) FILTER (WHERE l."provider_charge_id" = i."external_charge_id") AS "bound_count",
                 min(l."amount_cents") FILTER (WHERE l."provider_charge_id" = i."external_charge_id") AS "amount_cents"
          FROM "impound_payment_ledgers" l
          WHERE l."tenant_id" = c."tenant_id" AND l."yard_id" = c."yard_id" AND l."intent_id" = c."intent_id"
            AND l."operation" LIKE 'charge:%'
        ) ledger ON true
        WHERE c."tenant_id" = ${reach.tenantId}::uuid AND c."intent_id" = ${intentId}::uuid ${yards}`);
      if (!row) return null;
      return {
        processId: row.process_id, yardId: row.yard_id, currency: row.currency, provider: row.provider,
        expectedCents: row.expected_cents === null ? null : Number(row.expected_cents),
      };
    });
  }

  async readOfficial(
    reach: PayoutLedgerReach, intentId: string, target: PayoutReconciliationTarget,
    notice?: TrustedImpoundPayment,
  ): Promise<PayoutReconciliationWriteBody | null> {
    if (target.provider !== "stripe" || target.currency !== "BRL" || target.expectedCents === null) return null;
    const binding = await withTenantRls(this.client, reach.tenantId, async (tx) => {
      const intent = await new PrismaImpoundPaymentRepository(tx).findById(reach.tenantId, intentId);
      if (!intent || intent.provider !== target.provider || intent.processId !== target.processId) return null;

      const [payment, another] = await tx.impoundPaymentReceipt.findMany({
        where: { tenant_id: reach.tenantId, intent_id: intentId, provider: target.provider },
        take: 2,
      });
      if (!payment || another || payment.refunded_observed_cents > 0n || payment.dispute_id) return null;
      if (notice && (payment.provider_payment_intent_id !== notice.stripeCharge?.intentId ||
          payment.external_charge_id !== notice.stripeCharge.chargeId)) return null;

      const receipt = await new PrismaPayoutObligationRepository(tx, target.processId).findBySource({
        tenantId: reach.tenantId, channel: "NEW", paymentRef: payment.external_charge_id,
      });
      if (!receipt || receipt.yardId !== target.yardId || !receipt.evidenceRef.startsWith("evt_")) return null;
      if (notice && receipt.evidenceRef !== notice.externalEventId) return null;
      return { intent, payment, receipt };
    });
    if (!binding) return null;

    const { intent, payment, receipt } = binding;
    const { createRecordedPatioPaymentPortResolver } = await import("../subscription-billing/outbox/channel.runtime.js");
    const port = await createRecordedPatioPaymentPortResolver(this.client)(intent);
    return observeRecordedPayout(port, intentId, target, payment, receipt);
  }

  /** A reconsulta confirma a cobrança. O recibo público não contém a conta de cada crédito,
   * portanto não pode ser usado para reconstituir um comprovante individual de repasse. */
  async readPayoutConfirmation(notice: TrustedImpoundPayment): Promise<ImpoundPayoutConfirmation | undefined> {
    const { tenantId, intentId, stripeCharge } = notice;
    const reach = { tenantId };
    const target = await this.findCharge(reach, intentId);
    if (!target || target.provider !== notice.provider || !stripeCharge?.chargeId) return;
    const official = await this.readOfficial(reach, intentId, target, notice);
    if (!official || official.state !== "PAID" || official.evidenceRef !== notice.externalEventId ||
        official.accumulatedCents !== notice.paidCents ||
        Date.parse(official.confirmedAt) !== notice.providerPaidAt?.getTime() || official.recipientCredits.length) return;
    return {
      payment: { ...official, tenantId, yardId: target.yardId, channel: "NEW", recipientCredits: [] },
      legacyChargePosition: undefined,
      legacyConfirmation: this.legacyConfirmation,
    };
  }

  async record(tenantId: string, processId: string, payment: NewObligationPaymentConfirmation): Promise<PayoutObligationReceiptDecision> {
    return withTenantRls(this.client, tenantId, async (tx) =>
      persistPayoutObligationReceipt(
        { payment },
        { receipts: new PrismaPayoutObligationRepository(tx, processId), legacyConfirmation: this.legacyConfirmation },
      ));
  }
}
