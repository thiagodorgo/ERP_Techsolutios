import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  PayoutHoldReason,
  PayoutLedgerDetail,
  PayoutLedgerFilter,
  PayoutLedgerPart,
  PayoutLedgerReach,
  PayoutLedgerReader,
  PayoutLedgerRow,
  PayoutLedgerSummary,
  PayoutLedgerView,
  PayoutPartStatus,
  YardMonthlyPayout,
} from "./payout-ledger.types.js";

// B-LEG-M05-10 (F1) — o livro de repasses lido por SQL. O livro nasce junto com a cobrança, antes de alguém pagar: só
// entra na leitura o que foi pago e quitado, senão "a repassar" somaria dinheiro que não entrou. Cobrança cancelada ou
// estornada não entra. As contas são do banco; a tela não soma.

const money = (expression: Prisma.Sql) => Prisma.sql`(COALESCE(${expression}, 0)::numeric(16,2))::text`;

function paidCharges(reach: PayoutLedgerReach, now: Date, recentMonthsOnly = false): Prisma.Sql {
  const yardMonth = Prisma.sql`date_trunc('month', ${now}::timestamptz AT TIME ZONE y."timezone")`;
  const yards = reach.yardIds === undefined ? Prisma.empty : Prisma.sql`AND c."yard_id"::text = ANY(${[...reach.yardIds]}::text[])`;
  return Prisma.sql`
    SELECT c."id", c."intent_id", c."yard_id", y."name" AS "yard_name", y."timezone", p."vehicle_plate", p."removal_document_number",
           c."service_due_amount", c."gateway_fee_amount",
           COALESCE(ledger."platform_margin_cents"::numeric / 100, c."platform_margin_amount") AS "platform_margin_amount",
           COALESCE(ledger."amount_cents"::numeric / 100, c."gross_amount") AS "gross_amount",
           COALESCE(ledger."provider_fee_cents"::numeric / 100, c."gateway_fee_amount") AS "payer_fee_amount",
           c."tax_invoice_amount", c."tax_municipal_amount", c."distributable_base_amount",
           c."tax_invoice_amount" + c."tax_municipal_amount" AS "taxes", c."rule_accounts", c."rule_snapshot",
           i."paid_amount", i."settled_at",
           CASE WHEN cardinality(i."methods") = 1 THEN i."methods"[1] END AS "payment_method",
           date_trunc('month', i."settled_at" AT TIME ZONE y."timezone") AS "month",
           date_trunc('month', i."settled_at" AT TIME ZONE y."timezone") = ${yardMonth} AS "this_month",
           ${yardMonth} AS "current_month"
    FROM "payout_charges" c
    JOIN "impound_payment_intents" i ON i."tenant_id" = c."tenant_id" AND i."id" = c."intent_id"
    LEFT JOIN LATERAL (
      SELECT l."amount_cents", l."platform_margin_cents", l."provider_fee_cents"
      FROM "impound_payment_ledgers" l
      WHERE l."tenant_id" = c."tenant_id" AND l."yard_id" = c."yard_id" AND l."intent_id" = c."intent_id"
        AND l."operation" LIKE 'charge:%'
      ORDER BY l."operation" LIMIT 1
    ) ledger ON true
    JOIN "impound_processes" p ON p."tenant_id" = c."tenant_id" AND p."id" = c."process_id"
    JOIN "yards" y ON y."tenant_id" = c."tenant_id" AND y."id" = c."yard_id"
    WHERE c."tenant_id" = ${reach.tenantId}::uuid AND i."status" = 'settled' AND i."settled_at" IS NOT NULL
      AND c."status" NOT IN ('CANCELLED', 'REVERSED') ${yards}
      ${recentMonthsOnly ? Prisma.sql`AND i."settled_at" <= ${now}::timestamptz
        AND i."settled_at" >= ((${yardMonth} - INTERVAL '6 months') AT TIME ZONE y."timezone")` : Prisma.empty}`;
}

/** As partes dos recebedores e o que está retido. O que fica com a organização e a margem só aparecem na memória. */
function partsOf(tenantId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT a."id", 'share' AS "kind", a."charge_id", a."recipient_id", a."rate", a."rule_version", a."amount", a."amount" AS "original_amount",
           a."status"::text AS "status", NULL::text AS "reason"
    FROM "payout_allocations" a
    WHERE a."tenant_id" = ${tenantId}::uuid AND a."kind" = 'RULE'
    UNION ALL
    SELECT h."id", 'hold', h."charge_id", h."due_recipient_id", NULL::numeric, NULL::integer, h."remaining_amount", h."amount", h."status", h."reason"
    FROM "payout_holds" h
    WHERE h."tenant_id" = ${tenantId}::uuid`;
}

const OPEN_PART = Prisma.sql`((part."kind" = 'share' AND part."status" IN ('CALCULATED', 'SENT', 'SETTLED')) OR (part."kind" = 'hold' AND part."status" = 'DUE'))`;

const VIEW_SQL: Readonly<Record<PayoutLedgerView, Prisma.Sql>> = {
  to_pay: Prisma.sql`AND part."kind" = 'share' AND part."status" IN ('CALCULATED', 'SENT')`,
  settled: Prisma.sql`AND part."kind" = 'share' AND part."status" = 'SETTLED'`,
  retained: Prisma.sql`AND part."kind" = 'hold'`,
  month_fees: Prisma.sql`AND paid."this_month" AND paid."payer_fee_amount" > 0`,
  month_taxes: Prisma.sql`AND paid."this_month" AND paid."taxes" > 0`,
};

type YardMonthlyPayoutRecord = {
  yard_id: string;
  month: string;
  closed: boolean;
  amount_cents: string;
  previous_amount_cents: string | null;
};

function mapYardMonthlyPayout(row: YardMonthlyPayoutRecord): YardMonthlyPayout {
  const previous = BigInt(row.previous_amount_cents ?? "0");
  const current = BigInt(row.amount_cents);
  return {
    yardId: row.yard_id,
    month: row.month,
    closed: row.closed,
    payoutCents: row.amount_cents,
    previousPayoutCents: row.previous_amount_cents,
    dropAlert: row.closed && previous > 0n && (previous - current) * 100n >= previous * 20n,
  };
}

type PartRecord = {
  id: string; kind: "share" | "hold"; recipient_name: string | null; percentage: string | null;
  amount: string; status: string; reason: PayoutHoldReason | null;
};
type RowRecord = PartRecord & {
  payout_id: string; charge_id: string; intent_id: string; vehicle_plate: string | null; removal_document_number: string | null; yard_id: string; yard_name: string; timezone: string;
  payment_method: string | null; settled_at: Date; paid_amount: string; gateway_fee: string; taxes: string; platform_margin: string;
};

const STATUS: Readonly<Record<string, PayoutPartStatus>> = {
  CALCULATED: "TO_PAY", SENT: "SENT", SETTLED: "SETTLED", DUE: "RETAINED", RELEASED: "RELEASED", CANCELLED: "CANCELLED", REVERSED: "CANCELLED",
};

function statusOf(value: string): PayoutPartStatus {
  const status = STATUS[value];
  if (!status) throw new Error("Unexpected payout part status");
  return status;
}

export class RlsPrismaPayoutLedgerReader implements PayoutLedgerReader {
  constructor(private readonly client: PrismaClient) {}

  async list(reach: PayoutLedgerReach, filter: PayoutLedgerFilter, now: Date) {
    const from = Prisma.sql`
      FROM (${partsOf(reach.tenantId)}) part
      JOIN (${paidCharges(reach, now)}) paid ON paid."id" = part."charge_id"
      LEFT JOIN "payout_recipients" r ON r."tenant_id" = ${reach.tenantId}::uuid AND r."id" = part."recipient_id"
      WHERE ${OPEN_PART}
        ${filter.view ? VIEW_SQL[filter.view] : Prisma.empty}
        ${filter.yardId ? Prisma.sql`AND paid."yard_id" = ${filter.yardId}::uuid` : Prisma.empty}
        ${filter.plate ? Prisma.sql`AND strpos(upper(regexp_replace(COALESCE(paid."vehicle_plate", ''), '[^A-Za-z0-9]', '', 'g')), ${filter.plate}) > 0` : Prisma.empty}
        ${filter.month ? Prisma.sql`AND to_char(paid."month", 'YYYY-MM') = ${filter.month}` : Prisma.empty}`;
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const [totals] = await tx.$queryRaw<{ total: number; total_amount: string }[]>(Prisma.sql`
        SELECT count(*)::int AS "total", COALESCE(SUM(part."amount"), 0)::numeric(30,2)::text AS "total_amount"
        ${from}`);
      const rows = await tx.$queryRaw<RowRecord[]>(Prisma.sql`
        SELECT part."id", part."kind", part."status", part."reason", r."display_name" AS "recipient_name",
               COALESCE(part."rate", (paid."rule_accounts" -> part."recipient_id"::text ->> 'percentage')::numeric)::numeric(9,6)::text AS "percentage",
               ${money(Prisma.sql`part."amount"`)} AS "amount",
               paid."id" AS "payout_id", paid."id" AS "charge_id", paid."intent_id", paid."vehicle_plate", paid."removal_document_number", paid."yard_id", paid."yard_name", paid."timezone",
               paid."payment_method", paid."settled_at",
               ${money(Prisma.sql`paid."paid_amount"`)} AS "paid_amount", ${money(Prisma.sql`paid."payer_fee_amount"`)} AS "gateway_fee",
               ${money(Prisma.sql`paid."taxes"`)} AS "taxes", ${money(Prisma.sql`paid."platform_margin_amount"`)} AS "platform_margin"
        ${from}
        ORDER BY paid."settled_at" DESC, paid."id", part."kind" DESC, part."amount" DESC, part."id"
        LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`);
      return { rows: rows.map(mapRow), total: totals?.total ?? 0, totalAmount: totals?.total_amount ?? "0.00" };
    }, { isolationLevel: "RepeatableRead" });
  }

  async summary(reach: PayoutLedgerReach, now: Date): Promise<PayoutLedgerSummary> {
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const paid = paidCharges(reach, now);
      const parts = await tx.$queryRaw<{ bucket: "to_pay" | "settled" | "retained"; reason: PayoutHoldReason | null; amount: string; count: number; whole: boolean }[]>(Prisma.sql`
        SELECT bucket, "reason", ${money(Prisma.sql`SUM("amount")`)} AS "amount", count(*)::int AS "count", GROUPING("reason") = 1 AS "whole"
        FROM (
          SELECT CASE WHEN part."kind" = 'hold' THEN 'retained' WHEN part."status" = 'SETTLED' THEN 'settled' ELSE 'to_pay' END AS bucket,
                 part."reason", part."amount"
          FROM (${partsOf(reach.tenantId)}) part JOIN (${paid}) paid ON paid."id" = part."charge_id"
          WHERE ${OPEN_PART}
        ) classified
        GROUP BY GROUPING SETS ((bucket), (bucket, "reason"))
        ORDER BY bucket, "reason"`);
      // Tarifa e impostos são do pagamento: somados uma vez por cobrança, nunca por parte.
      const [charges] = await tx.$queryRaw<{ fees: string; fee_count: number; taxes: string; tax_count: number }[]>(Prisma.sql`
        SELECT ${money(Prisma.sql`SUM(paid."payer_fee_amount")`)} AS "fees", (count(*) FILTER (WHERE paid."payer_fee_amount" > 0))::int AS "fee_count",
               ${money(Prisma.sql`SUM(paid."taxes")`)} AS "taxes", (count(*) FILTER (WHERE paid."taxes" > 0))::int AS "tax_count"
        FROM (${paid}) paid WHERE paid."this_month"`);
      const months = await tx.$queryRaw<{ month: string; yards: string; retained: string; organization: string; platform_margin: string; charges: string; gross: string }[]>(Prisma.sql`
        SELECT to_char(paid."month", 'YYYY-MM') AS "month",
               ${money(Prisma.sql`SUM(split."yards")`)} AS "yards", ${money(Prisma.sql`SUM(split."retained")`)} AS "retained",
               ${money(Prisma.sql`SUM(paid."service_due_amount" - split."yards" - split."retained" - paid."gateway_fee_amount" - paid."taxes")`)} AS "organization",
               ${money(Prisma.sql`SUM(paid."platform_margin_amount")`)} AS "platform_margin",
               ${money(Prisma.sql`SUM(paid."payer_fee_amount" + paid."taxes")`)} AS "charges", ${money(Prisma.sql`SUM(paid."gross_amount")`)} AS "gross"
        FROM (${paid}) paid
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(part."amount") FILTER (WHERE part."kind" = 'share'), 0) AS "yards",
                 COALESCE(SUM(part."amount") FILTER (WHERE part."kind" = 'hold'), 0) AS "retained"
          FROM (${partsOf(reach.tenantId)}) part WHERE part."charge_id" = paid."id" AND ${OPEN_PART}
        ) split
        GROUP BY paid."month" ORDER BY paid."month" DESC LIMIT 6`);
      const yards = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`
        SELECT DISTINCT paid."yard_id" AS "id", paid."yard_name" AS "name" FROM (${paid}) paid ORDER BY "name", "id"`);
      const yardMonthlyPayouts = await tx.$queryRaw<YardMonthlyPayoutRecord[]>(Prisma.sql`
        WITH monthly AS (
          SELECT paid."yard_id", paid."month", paid."current_month",
                 trunc(COALESCE(SUM(part."amount"), 0) * 100) AS "amount_cents"
          FROM (${paidCharges(reach, now, true)}) paid
          LEFT JOIN (${partsOf(reach.tenantId)}) part
            ON part."charge_id" = paid."id" AND part."kind" = 'share' AND ${OPEN_PART}
          GROUP BY paid."yard_id", paid."month", paid."current_month"
        ), months AS (
          SELECT "yard_id", "month", "current_month" FROM monthly
          UNION
          SELECT "yard_id", "month" + INTERVAL '1 month', "current_month" FROM monthly WHERE "amount_cents" > 0
        )
        SELECT m."yard_id", to_char(m."month", 'YYYY-MM') AS "month",
               m."month" < m."current_month" AS "closed",
               COALESCE(cur."amount_cents", 0)::text AS "amount_cents",
               prev."amount_cents"::text AS "previous_amount_cents"
        FROM months m
        LEFT JOIN monthly cur ON cur."yard_id" = m."yard_id" AND cur."month" = m."month"
        LEFT JOIN monthly prev ON prev."yard_id" = m."yard_id" AND prev."month" = m."month" - INTERVAL '1 month'
        WHERE m."month" BETWEEN m."current_month" - INTERVAL '5 months' AND m."current_month"
        ORDER BY m."yard_id", m."month"`);
      const totalOf = (bucket: string) => {
        const row = parts.find((part) => part.bucket === bucket && part.whole);
        return { amount: row?.amount ?? "0.00", count: row?.count ?? 0 };
      };
      return {
        toPay: totalOf("to_pay"),
        settled: totalOf("settled"),
        retained: totalOf("retained"),
        monthFees: { amount: charges?.fees ?? "0.00", count: charges?.fee_count ?? 0 },
        monthTaxes: { amount: charges?.taxes ?? "0.00", count: charges?.tax_count ?? 0 },
        retainedByReason: parts.flatMap((part) => (part.bucket === "retained" && !part.whole && part.reason ? [{ reason: part.reason, amount: part.amount, count: part.count }] : [])),
        months: months.reverse().map(({ platform_margin: platformMargin, ...month }) => ({ ...month, platformMargin })),
        yards,
        yardMonthlyPayouts: yardMonthlyPayouts.map(mapYardMonthlyPayout),
      };
    }, { isolationLevel: "RepeatableRead" });
  }

  async find(reach: PayoutLedgerReach, payoutId: string): Promise<PayoutLedgerDetail | null> {
    return withTenantRls(this.client, reach.tenantId, async (tx) => {
      const [charge] = await tx.$queryRaw<ChargeRecord[]>(Prisma.sql`
        SELECT paid."id", paid."intent_id", paid."vehicle_plate", paid."removal_document_number", paid."yard_id", paid."yard_name", paid."timezone",
               paid."payment_method", paid."settled_at", ${money(Prisma.sql`paid."paid_amount"`)} AS "paid_amount",
               ${money(Prisma.sql`paid."gross_amount"`)} AS "gross", ${money(Prisma.sql`paid."platform_margin_amount"`)} AS "platform_margin",
               ${money(Prisma.sql`paid."service_due_amount"`)} AS "service_due", ${money(Prisma.sql`paid."payer_fee_amount"`)} AS "gateway_fee",
               ${money(Prisma.sql`paid."tax_invoice_amount"`)} AS "invoice_tax", ${money(Prisma.sql`paid."tax_municipal_amount"`)} AS "municipal_tax",
               ${money(Prisma.sql`paid."distributable_base_amount"`)} AS "distributable_base",
               (paid."rule_snapshot" ->> 'yardPercentage')::numeric(9,6)::text AS "yard_percentage",
               ${money(Prisma.sql`paid."service_due_amount" - paid."gateway_fee_amount" - paid."taxes" - (
                 SELECT COALESCE(SUM(part."amount"), 0) FROM (${partsOf(reach.tenantId)}) part WHERE part."charge_id" = paid."id" AND ${OPEN_PART})`)} AS "organization_net"
        FROM (${paidCharges(reach, new Date(0))}) paid WHERE paid."id" = ${payoutId}::uuid`);
      if (!charge) return null;
      const parts = await tx.$queryRaw<(PartRecord & { original_amount: string; rule_version: number | null })[]>(Prisma.sql`
        SELECT part."id", part."kind", part."status", part."reason", r."display_name" AS "recipient_name",
               COALESCE(part."rate", (c."rule_accounts" -> part."recipient_id"::text ->> 'percentage')::numeric)::numeric(9,6)::text AS "percentage",
               COALESCE(part."rule_version", (c."rule_snapshot" ->> 'version')::integer) AS "rule_version",
               ${money(Prisma.sql`part."amount"`)} AS "amount", ${money(Prisma.sql`part."original_amount"`)} AS "original_amount"
        FROM (${partsOf(reach.tenantId)}) part
        JOIN "payout_charges" c ON c."tenant_id" = ${reach.tenantId}::uuid AND c."id" = part."charge_id"
        LEFT JOIN "payout_recipients" r ON r."tenant_id" = ${reach.tenantId}::uuid AND r."id" = part."recipient_id"
        WHERE part."charge_id" = ${payoutId}::uuid
        ORDER BY part."kind" DESC, part."amount" DESC, part."id"`);
      return mapDetail(charge, parts.map((part): PayoutLedgerPart => ({
        id: part.id, kind: part.kind, recipientName: part.recipient_name, percentage: part.percentage, ruleVersion: part.rule_version,
        amount: part.amount, originalAmount: part.original_amount, status: statusOf(part.status), holdReason: part.reason,
      })));
    });
  }
}

type ChargeRecord = {
  id: string; intent_id: string; vehicle_plate: string | null; removal_document_number: string | null; yard_id: string; yard_name: string; timezone: string;
  payment_method: string | null; settled_at: Date; paid_amount: string; gross: string; platform_margin: string; service_due: string; gateway_fee: string;
  invoice_tax: string; municipal_tax: string; distributable_base: string; yard_percentage: string | null; organization_net: string;
};

function mapDetail(row: ChargeRecord, parts: readonly PayoutLedgerPart[]): PayoutLedgerDetail {
  return {
    id: row.id, chargeId: row.id, intentId: row.intent_id, vehiclePlate: row.vehicle_plate, removalDocumentNumber: row.removal_document_number, yardId: row.yard_id, yardName: row.yard_name,
    timezone: row.timezone, paymentMethod: row.payment_method, paidAt: row.settled_at, paidAmount: row.paid_amount,
    calculation: {
      gross: row.gross, platformMargin: row.platform_margin, serviceDue: row.service_due, gatewayFee: row.gateway_fee, invoiceTax: row.invoice_tax,
      municipalTax: row.municipal_tax, distributableBase: row.distributable_base, yardPercentage: row.yard_percentage, organizationNet: row.organization_net,
    },
    parts,
  };
}

function mapRow(row: RowRecord): PayoutLedgerRow {
  return {
    id: row.id, payoutId: row.payout_id, chargeId: row.charge_id, intentId: row.intent_id, kind: row.kind, vehiclePlate: row.vehicle_plate, removalDocumentNumber: row.removal_document_number,
    yardId: row.yard_id, yardName: row.yard_name, timezone: row.timezone, recipientName: row.recipient_name, paymentMethod: row.payment_method,
    paidAt: row.settled_at, paidAmount: row.paid_amount, gatewayFee: row.gateway_fee, taxes: row.taxes, platformMargin: row.platform_margin,
    percentage: row.percentage, amount: row.amount, status: statusOf(row.status), holdReason: row.reason,
  };
}
