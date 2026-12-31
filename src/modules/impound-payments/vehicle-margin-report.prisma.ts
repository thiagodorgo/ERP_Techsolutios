// d15marg · etapa 5 · leitura Prisma do relatório de recebido por fora. Só leitura, SEMPRE no contexto do
// tenant (withTenantRls): a empresa vê só as próprias baixas; a plataforma consulta cada tenant em separado.
// A margem estimada usa o percentual VIGENTE na data do pagamento (resolvePlatformMarginSnapshot); sem regra
// vigente a estimativa fica vazia. Nada aqui grava, cobra ou cria dívida.

import { Prisma, type PrismaClient } from "@prisma/client";
import { moneyToCents } from "../charging/charge.validators.js";
import { withTenantRls } from "../../database/rls.js";
import { resolvePlatformMarginSnapshot, type PayoutPlatformMarginRule } from "../payouts/payout-platform-margin.service.js";
import {
  buildVehicleMarginReport,
  withVehicleDirectMarginReport,
  type VehicleMarginReport,
  type VehicleDirectMarginReportRow,
  type VehicleMarginReportRate,
} from "./vehicle-margin-report.service.js";

export type VehicleMarginReportReader = {
  read(tenantId: string, opts?: { yardId?: string }): Promise<VehicleMarginReport>;
};

export function createVehicleMarginReportRepository(client: PrismaClient): VehicleMarginReportReader {
  return {
    async read(tenantId, opts = {}) {
      return withTenantRls(client, tenantId, async (tx) => {
        const [rateRows, settlements, directRows] = await Promise.all([
          tx.platformPayoutShareRate.findMany({
            where: { tenant_id: tenantId, status: { in: ["ACTIVE", "ARCHIVED"] } },
            select: {
              id: true, version: true, status: true, rate_percent: true,
              effective_from: true, effective_to: true, contract_approved_at: true,
            },
          }),
          tx.impoundManualSettlement.findMany({
            where: {
              tenant_id: tenantId,
              origin: "counter",
              payment_intent_id: null,
              // Recebimento estornado não é dinheiro recebido: sai da contagem, do total e da margem estimada.
              reversal: { is: null },
              ...(opts.yardId ? { process: { yard_id: opts.yardId } } : {}),
            },
            select: {
              paid_at: true, amount: true, payment_method: true,
              process: { select: { yard_id: true, yard: { select: { name: true } } } },
            },
            orderBy: { paid_at: "asc" },
          }),
          readDirectRows(tx, tenantId, opts.yardId),
        ]);

        const rules: PayoutPlatformMarginRule[] = rateRows.flatMap((row) => {
          if ((row.status !== "ACTIVE" && row.status !== "ARCHIVED") || row.effective_from === null) return [];
          return [{
            id: row.id,
            version: row.version,
            status: row.status,
            percentage: row.rate_percent.toFixed(6),
            validFrom: row.effective_from,
            validTo: row.effective_to,
            contractApprovedAt: row.contract_approved_at,
          }];
        });

        const rateAt = (paidAt: Date): VehicleMarginReportRate => {
          const snapshot = resolvePlatformMarginSnapshot(rules, paidAt, { includeArchived: true });
          if (snapshot.platformMarginRuleId === null) {
            return { rateId: null, version: null, ratePercent: null };
          }
          return {
            rateId: snapshot.platformMarginRuleId,
            version: snapshot.platformMarginRuleVersion,
            ratePercent: snapshot.platformMarginRate,
          };
        };

        const external = buildVehicleMarginReport(
          settlements.map((row) => ({
            paidAt: row.paid_at,
            amountCents: moneyToCents(row.amount.toFixed(2)),
            yardId: row.process.yard_id,
            ...(row.process.yard?.name ? { yardName: row.process.yard.name } : {}),
            paymentMethod: row.payment_method,
          })),
          rateAt,
        );
        return withVehicleDirectMarginReport(external, directRows);
      });
    },
  };
}

async function readDirectRows(tx: Prisma.TransactionClient, tenantId: string, yardId?: string): Promise<VehicleDirectMarginReportRow[]> {
  const rows = await tx.$queryRaw<{
    receiptRef: string; month: string; yardId: string; yardName: string;
    base: bigint; original: bigint; adjustment: bigint; processingFee: bigint | null; ratePercent: string; providerNet: bigint | null; disputed: boolean;
  }[]>`
    WITH payments AS (
      SELECT ledger.canonical_payment_ref, ledger.yard_id,
        min(ledger.competence_month) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL) AS month,
        max(ledger.evidence->>'attemptId') FILTER (WHERE ledger.adjustment_of_entry_id IS NULL) AS attempt_id,
        min(ledger.rate_percent) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL)::text AS rate_percent,
        sum(ledger.base_cents) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL)::bigint AS base,
        sum(ledger.margin_cents) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL)::bigint AS original,
        COALESCE(sum(ledger.margin_cents) FILTER (WHERE ledger.adjustment_of_entry_id IS NOT NULL), 0)::bigint AS adjustment,
        array_agg(ledger.id) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL) AS origin_ids
      FROM vehicle_margin_ledger_entries ledger
      WHERE ledger.tenant_id = ${tenantId}::uuid AND ledger.payment_receipt_id IS NOT NULL
        ${yardId ? Prisma.sql`AND ledger.yard_id = ${yardId}::uuid` : Prisma.empty}
      GROUP BY ledger.canonical_payment_ref, ledger.yard_id
      HAVING count(*) FILTER (WHERE ledger.adjustment_of_entry_id IS NULL) > 0
    )
    SELECT p.canonical_payment_ref AS "receiptRef", to_char(p.month, 'YYYY-MM') AS month, p.yard_id AS "yardId",
      y.name AS "yardName", p.base, p.original, p.adjustment, p.rate_percent AS "ratePercent",
      CASE WHEN p.base = a.service_cents THEN a.fee_cents END AS "processingFee",
      (SELECT fee.observed_cents - fee.refunded_cents FROM vehicle_margin_fee_evidence fee
        WHERE fee.tenant_id = ${tenantId}::uuid AND fee.attempt_id = a.id AND fee.observed_cents = a.margin_cents AND fee.available
        ORDER BY fee.refunded_cents DESC, fee.observed_at DESC, fee.balance_transaction_id DESC LIMIT 1) AS "providerNet",
      EXISTS (
        SELECT 1 FROM vehicle_margin_dispute_events d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.origin_entry_id = ANY(p.origin_ids) AND d.phase = 'open'
          AND NOT EXISTS (
            SELECT 1 FROM vehicle_margin_dispute_events closed
            WHERE closed.tenant_id = d.tenant_id AND closed.origin_entry_id = d.origin_entry_id
              AND closed.provider_dispute_id = d.provider_dispute_id AND closed.phase IN ('won', 'lost')
          )
      ) AS disputed
    FROM payments p JOIN yards y ON y.tenant_id = ${tenantId}::uuid AND y.id = p.yard_id
    LEFT JOIN vehicle_direct_charge_attempts a ON a.tenant_id = ${tenantId}::uuid AND a.id::text = p.attempt_id
    ORDER BY p.month DESC, p.yard_id, p.canonical_payment_ref
  `;
  return rows.map<VehicleDirectMarginReportRow>(({ base, original, adjustment, providerNet, processingFee, disputed, ...row }) => {
    const received = providerNet !== null && providerNet === original + adjustment;
    return {
      ...row, serviceCents: Number(base), processingFeeCents: processingFee === null ? null : Number(processingFee),
      originalMarginCents: Number(original), adjustmentCents: Number(adjustment),
      receivedMarginCents: received && !disputed ? Number(providerNet) : 0,
      state: disputed ? "disputed" : received ? "received" : "reconciling",
    };
  });
}
