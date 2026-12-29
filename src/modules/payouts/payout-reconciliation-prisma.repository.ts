import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { LegacyObligationConfirmationPort } from "./payout-legacy-confirmation.port.js";
import { PrismaPayoutObligationRepository } from "./payout-obligation-prisma.repository.js";
import type { NewObligationPaymentConfirmation, PayoutObligationReceiptDecision } from "./payout-obligation.types.js";
import { persistPayoutObligationReceipt } from "./payout-settlement.service.js";
import type { PayoutLedgerReach } from "./payout-ledger.types.js";
import type { PayoutReceiptFact, PayoutReconciliationFacts, PayoutReconciliationReader } from "./payout-reconciliation.service.js";

export type PayoutReconciliationTarget = {
  readonly processId: string;
  readonly yardId: string;
  readonly currency: string;
  readonly provider: string;
};

type ChargeRecord = {
  id: string; process_id: string; settled: boolean; settled_at: Date | null; gross_cents: bigint; has_book: boolean;
  parts: number; settled_parts: number; amount_cents: bigint; credited_cents: bigint; retained_cents: bigint;
};
type ReceiptRecord = {
  own_payment: boolean; channel: PayoutReceiptFact["channel"]; kind: PayoutReceiptFact["kind"];
  expected_cents: bigint; accumulated_cents: bigint; confirmed_at: string; refund_case: PayoutReceiptFact["refundCase"];
};

const cents = (expression: Prisma.Sql) => Prisma.sql`(COALESCE(${expression}, 0) * 100)::bigint`;

export class RlsPrismaPayoutReconciliationReader implements PayoutReconciliationReader {
  constructor(private readonly client: PrismaClient) {}

  async find(reach: PayoutLedgerReach, intentId: string): Promise<PayoutReconciliationFacts | null> {
    const tenantId = Prisma.sql`${reach.tenantId}::uuid`;
    const yards = reach.yardIds === undefined ? Prisma.empty : Prisma.sql`AND c."yard_id"::text = ANY(${[...reach.yardIds]}::text[])`;
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const [charge] = await tx.$queryRaw<ChargeRecord[]>(Prisma.sql`
        SELECT c."id", c."process_id", i."status" = 'settled' AND i."settled_at" IS NOT NULL AS "settled", i."settled_at",
               COALESCE(ledger."amount_cents", ${cents(Prisma.sql`c."gross_amount"`)}) AS "gross_cents",
               ledger."amount_cents" IS NOT NULL AS "has_book",
               part."parts", part."settled_parts", part."amount_cents", part."credited_cents", held."retained_cents"
        FROM "payout_charges" c
        JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
        LEFT JOIN LATERAL (
          SELECT l."amount_cents" FROM "impound_payment_ledgers" l
          WHERE l."tenant_id" = c."tenant_id" AND l."yard_id" = c."yard_id" AND l."intent_id" = c."intent_id"
            AND l."operation" LIKE 'charge:%'
          ORDER BY l."operation" LIMIT 1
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
        intentId, payoutId: charge.id, settled: charge.settled, paidAt: charge.settled_at, grossCents: charge.gross_cents,
        hasBook: charge.has_book,
        parts: { total: charge.parts, settled: charge.settled_parts, amountCents: charge.amount_cents, creditedCents: charge.credited_cents },
        retainedCents: charge.retained_cents,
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
      const rows = await tx.$queryRaw<Array<{ process_id: string; yard_id: string; currency: string; provider: string }>>(Prisma.sql`
        SELECT c."process_id", c."yard_id", i."currency", i."provider"
        FROM "payout_charges" c
        JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
        WHERE c."tenant_id" = ${reach.tenantId}::uuid AND c."intent_id" = ${intentId}::uuid ${yards}`);
      const row = rows[0];
      if (!row) return null;
      return { processId: row.process_id, yardId: row.yard_id, currency: row.currency, provider: row.provider };
    });
  }

  async record(tenantId: string, processId: string, payment: NewObligationPaymentConfirmation): Promise<PayoutObligationReceiptDecision> {
    return withTenantRls(this.client, tenantId, async (tx) =>
      persistPayoutObligationReceipt(
        { payment },
        { receipts: new PrismaPayoutObligationRepository(tx, processId), legacyConfirmation: this.legacyConfirmation },
      ));
  }
}
