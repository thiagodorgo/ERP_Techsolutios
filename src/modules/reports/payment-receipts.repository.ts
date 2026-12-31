import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { PaymentReceiptFact, PaymentReceiptHeld, PaymentReceiptQuery, PaymentReceiptSource } from "./payment-receipts.types.js";

// B-LEG-M13-05c — leitura do livro de repasses por SQL, dentro de withTenantRls. Só pagamento quitado tem partes; cobrança
// cancelada ou estornada por inteiro não entra. Estorno recusado (FAILED) não reduz a parte.

const money = (expression: Prisma.Sql) => Prisma.sql`(COALESCE(${expression}, 0)::numeric(16,2))::text`;
const REFUND_COUNTS = Prisma.sql`head."status" <> 'FAILED'`;

function payments(query: PaymentReceiptQuery): Prisma.Sql {
  const { tenantId, from, to, yardIds, branchId, yardId, method, search } = query;
  return Prisma.sql`
    SELECT c."id", c."tax_invoice_amount", c."tax_municipal_amount", i."status" AS "payment_status", i."held_amount", i."currency",
           y."timezone", y."id" AS "yard_id", y."name" AS "yard_name", b."id" AS "branch_id", b."name" AS "branch_name",
           p."vehicle_plate", p."removal_document_number", i."settled_at", i."created_at" AS "issued_at",
           COALESCE(book."amount_cents"::numeric / 100, c."gross_amount") AS "gross_amount",
           COALESCE(book."provider_fee_cents"::numeric / 100, c."gateway_fee_amount") AS "fee_amount",
           paid_by."method"
    FROM "payout_charges" c
    JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
    JOIN "impound_processes" p ON p."tenant_id" = c."tenant_id" AND p."id" = c."process_id"
    JOIN "yards" y ON y."tenant_id" = c."tenant_id" AND y."id" = c."yard_id"
    LEFT JOIN "branches" b ON b."tenant_id" = y."tenant_id" AND b."id" = y."branch_id"
    LEFT JOIN LATERAL (
      SELECT l."amount_cents", l."provider_fee_cents", l."tariff_payment_method", count(*) OVER () AS "charges"
      FROM "impound_payment_ledgers" l
      WHERE l."tenant_id" = c."tenant_id" AND l."yard_id" = c."yard_id" AND l."intent_id" = c."intent_id" AND l."operation" LIKE 'charge:%'
      ORDER BY l."operation" LIMIT 1
    ) book ON true
    CROSS JOIN LATERAL (
      SELECT CASE WHEN cardinality(i."methods") = 1 THEN i."methods"[1] WHEN book."charges" = 1 THEN book."tariff_payment_method" END AS "method"
    ) paid_by
    WHERE c."tenant_id" = ${tenantId}::uuid AND c."status" NOT IN ('CANCELLED', 'REVERSED')
      AND (i."created_at" AT TIME ZONE y."timezone")::date BETWEEN ${from}::date AND ${to}::date
      ${yardIds === undefined ? Prisma.empty : Prisma.sql`AND c."yard_id"::text = ANY(${[...yardIds]}::text[])`}
      ${yardId ? Prisma.sql`AND c."yard_id" = ${yardId}::uuid` : Prisma.empty}
      ${branchId ? Prisma.sql`AND y."branch_id" = ${branchId}::uuid` : Prisma.empty}
      ${search ? Prisma.sql`AND p."vehicle_plate" ILIKE ${`%${search}%`}` : Prisma.empty}
      ${method === "unknown" ? Prisma.sql`AND paid_by."method" IS NULL` : method ? Prisma.sql`AND paid_by."method" = ${method}` : Prisma.empty}`;
}

function parts(tenantId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT a."id", a."charge_id", a."kind", a."status"::text AS "status", NULL::text AS "reason", a."recipient_id", a."amount",
           s."credited_amount", s."credited_at",
           (SELECT SUM(rp."amount") FROM "payout_refund_parts" rp
              JOIN "payout_refunds" head ON head."tenant_id" = rp."tenant_id" AND head."id" = rp."refund_id" AND ${REFUND_COUNTS}
             WHERE rp."tenant_id" = a."tenant_id" AND rp."allocation_id" = a."id") AS "refunded"
    FROM "payout_allocations" a
    LEFT JOIN "payout_settlements" s ON s."tenant_id" = a."tenant_id" AND s."allocation_id" = a."id"
    WHERE a."tenant_id" = ${tenantId}::uuid AND a."status" NOT IN ('CANCELLED', 'REVERSED')
    UNION ALL
    SELECT h."id", h."charge_id", 'HOLD', h."status", h."reason", h."due_recipient_id", h."amount", NULL::numeric, NULL::timestamptz,
           (SELECT SUM(hp."amount") FROM "payout_hold_refund_parts" hp
              JOIN "payout_refunds" head ON head."tenant_id" = hp."tenant_id" AND head."id" = hp."refund_id" AND ${REFUND_COUNTS}
             WHERE hp."tenant_id" = h."tenant_id" AND hp."hold_id" = h."id")
    FROM "payout_holds" h
    WHERE h."tenant_id" = ${tenantId}::uuid
      AND (h."status" <> 'CANCELLED' OR EXISTS (
        SELECT 1 FROM "payout_hold_refund_parts" hp WHERE hp."tenant_id" = h."tenant_id" AND hp."hold_id" = h."id"))`;
}

export class PrismaPaymentReceiptSource implements PaymentReceiptSource {
  constructor(private readonly client: PrismaClient) {}

  read(query: PaymentReceiptQuery) {
    const paid = payments(query);
    return withTenantRls(this.client, query.tenantId, async (tx) => {
      const facts = await tx.$queryRaw<PaymentReceiptFact[]>(Prisma.sql`
        SELECT part."id", paid."id" AS "paymentId", part."kind" AS "partKind", part."status" AS "partStatus", part."reason" AS "holdReason",
               ${money(Prisma.sql`part."amount"`)} AS "amount", part."credited_amount"::numeric(16,2)::text AS "creditedAmount",
               to_char(part."credited_at" AT TIME ZONE paid."timezone", 'YYYY-MM-DD') AS "confirmedOn",
               ${money(Prisma.sql`part."refunded"`)} AS "refundedAmount",
               r."id" AS "recipientId", r."display_name" AS "recipientName", r."kind" AS "recipientKind",
               to_char(paid."issued_at" AT TIME ZONE paid."timezone", 'YYYY-MM-DD') AS "issuedOn",
               to_char(paid."settled_at" AT TIME ZONE paid."timezone", 'YYYY-MM-DD') AS "paidOn",
               paid."vehicle_plate" AS "vehiclePlate", paid."removal_document_number" AS "removalDocumentNumber",
               paid."branch_id" AS "branchId", paid."branch_name" AS "branchName", paid."yard_id" AS "yardId", paid."yard_name" AS "yardName",
               paid."method" AS "paymentMethod", paid."currency",
               ${money(Prisma.sql`paid."gross_amount"`)} AS "grossAmount", ${money(Prisma.sql`paid."fee_amount"`)} AS "gatewayFee",
               ${money(Prisma.sql`paid."tax_invoice_amount"`)} AS "invoiceTax", ${money(Prisma.sql`paid."tax_municipal_amount"`)} AS "municipalTax"
        FROM (${parts(query.tenantId)}) part
        JOIN (${paid}) paid ON paid."id" = part."charge_id" AND paid."payment_status" = 'settled' AND paid."settled_at" IS NOT NULL
        LEFT JOIN "payout_recipients" r ON r."tenant_id" = ${query.tenantId}::uuid AND r."id" = part."recipient_id"
        WHERE part."amount" > 0 ${query.recipientId ? Prisma.sql`AND part."recipient_id" = ${query.recipientId}::uuid` : Prisma.empty}
        ORDER BY paid."issued_at" DESC, paid."id", array_position(ARRAY['RULE', 'HOLD', 'RESIDUAL', 'PLATFORM_MARGIN'], part."kind"), part."amount" DESC, part."id"`);
      const held = await tx.$queryRaw<PaymentReceiptHeld[]>(Prisma.sql`
        SELECT paid."currency", count(*)::int AS "count", ${money(Prisma.sql`SUM(paid."held_amount")`)} AS "amount"
        FROM (${paid}) paid WHERE paid."payment_status" <> 'settled' AND paid."held_amount" > 0
        GROUP BY paid."currency" ORDER BY paid."currency"`);
      return { facts, held };
    }, { isolationLevel: "RepeatableRead" });
  }

  async recordExport(tenantId: string, actorUserId: string, metadata: Readonly<Record<string, string | number>>): Promise<void> {
    await withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "reports.export.completed", entity: "payment_receipts_report", metadata } });
    });
  }
}
