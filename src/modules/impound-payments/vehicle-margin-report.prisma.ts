// d15marg · etapa 5 · leitura Prisma do relatório de recebido por fora. Só leitura, SEMPRE no contexto do
// tenant (withTenantRls): a empresa vê só as próprias baixas; a plataforma consulta cada tenant em separado.
// A margem estimada usa o percentual VIGENTE na data do pagamento (resolvePlatformMarginSnapshot); sem regra
// vigente a estimativa fica vazia. Nada aqui grava, cobra ou cria dívida.

import type { PrismaClient } from "@prisma/client";
import { moneyToCents } from "../charging/charge.validators.js";
import { withTenantRls } from "../../database/rls.js";
import { resolvePlatformMarginSnapshot, type PayoutPlatformMarginRule } from "../payouts/payout-platform-margin.service.js";
import {
  buildVehicleMarginReport,
  type VehicleMarginReport,
  type VehicleMarginReportRate,
} from "./vehicle-margin-report.service.js";

export type VehicleMarginReportReader = {
  read(tenantId: string, opts?: { yardId?: string }): Promise<VehicleMarginReport>;
};

export function createVehicleMarginReportRepository(client: PrismaClient): VehicleMarginReportReader {
  return {
    async read(tenantId, opts = {}) {
      return withTenantRls(client, tenantId, async (tx) => {
        const [rateRows, settlements] = await Promise.all([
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
              ...(opts.yardId ? { process: { yard_id: opts.yardId } } : {}),
            },
            select: {
              paid_at: true, amount: true, payment_method: true,
              process: { select: { yard_id: true, yard: { select: { name: true } } } },
            },
            orderBy: { paid_at: "asc" },
          }),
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

        return buildVehicleMarginReport(
          settlements.map((row) => ({
            paidAt: row.paid_at,
            amountCents: moneyToCents(row.amount.toFixed(2)),
            yardId: row.process.yard_id,
            ...(row.process.yard?.name ? { yardName: row.process.yard.name } : {}),
            paymentMethod: row.payment_method,
          })),
          rateAt,
        );
      });
    },
  };
}