import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { resolveActorAccessScope, canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { linkedYardIdsTx } from "../financial-entries/financial-entry-prisma.repository.js";
import type { CashSessionTransaction, FinancialCashSessionUow } from "./financial-cash-session.repository.js";
import type { FinancialCashSession } from "./financial-cash-session.types.js";

export class PrismaFinancialCashSessionUow implements FinancialCashSessionUow {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(tenantId: string, work: (ctx: CashSessionTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, async (tx) => work(this.context(tx)));
  }

  private context(tx: Prisma.TransactionClient): CashSessionTransaction {
    return {
      canAccessYard: async (tenantId, userId, yardId) => {
        const scope = await resolveActorAccessScope(
          { listByUserForTenant: (candidateUserId, candidateTenantId) => resolveCanonicalUserAccessScopes(tx, candidateUserId, candidateTenantId) },
          { tenantId, userId },
        );
        return canAccessRequiredYard(scope, yardId);
      },
      findLinkedAccount: async (tenantId, accountId, yardId) => {
        if (!(await linkedYardIdsTx(tx, tenantId, accountId)).includes(yardId)) return undefined;
        const account = await tx.financialAccount.findFirst({ where: { tenant_id: tenantId, id: accountId }, select: { is_active: true } });
        return account ? { isActive: account.is_active } : undefined;
      },
      findCurrent: async (tenantId, yardId, accountId) => {
        const row = await tx.financialCashSession.findFirst({ where: { tenant_id: tenantId, yard_id: yardId, account_id: accountId, status: "open" } });
        return row ? map(row) : undefined;
      },
      findOpenForUpdate: async (tenantId, cashSessionId) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM financial_cash_sessions
           WHERE tenant_id = ${tenantId}::uuid AND id = ${cashSessionId}::uuid AND status = 'open'
           FOR UPDATE
        `;
        if (rows.length !== 1) return undefined;
        const row = await tx.financialCashSession.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: cashSessionId } } });
        return row ? map(row) : undefined;
      },
      create: async (input) => {
        try {
          return map(
            await tx.financialCashSession.create({
              data: {
                tenant_id: input.tenantId,
                yard_id: input.yardId,
                account_id: input.accountId,
                opening_amount: centsToDecimal(input.openingAmountCents),
                opened_by: input.openedBy,
              },
            }),
          );
        } catch (error) {
          // Dois "abrir" ao mesmo tempo: o índice único parcial deixa passar um só. Depois disto o serviço só recusa.
          if ((error as { code?: unknown } | null)?.code === "P2002") return undefined;
          throw error;
        }
      },
      sumCashMovements: async (tenantId, cashSessionId) => {
        const rows = await tx.$queryRaw<Array<{ inflow_cents: bigint; outflow_cents: bigint }>>`
          SELECT COALESCE(round(sum(amount) FILTER (WHERE direction = 'in') * 100), 0)::bigint AS inflow_cents,
                 COALESCE(round(sum(amount) FILTER (WHERE direction = 'out') * 100), 0)::bigint AS outflow_cents
            FROM financial_entries
           WHERE tenant_id = ${tenantId}::uuid AND cash_session_id = ${cashSessionId}::uuid
             AND payment_method = 'cash' AND deleted_at IS NULL
        `;
        return { inflowCents: rows[0]?.inflow_cents ?? 0n, outflowCents: rows[0]?.outflow_cents ?? 0n };
      },
      close: async (tenantId, input) => {
        const row = await tx.financialCashSession.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: input.cashSessionId } },
          data: {
            status: "closed",
            expected_amount: centsToDecimal(input.expectedAmountCents),
            counted_amount: centsToDecimal(input.countedAmountCents),
            difference_amount: centsToDecimal(input.differenceAmountCents),
            difference_justification: input.differenceJustification,
            closed_by: input.closedBy,
            closed_at: input.closedAt,
          },
        });
        return map(row);
      },
    };
  }
}

type CashRow = Prisma.FinancialCashSessionGetPayload<Record<string, never>>;
function map(row: CashRow): FinancialCashSession {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    accountId: row.account_id,
    status: row.status as FinancialCashSession["status"],
    openingAmountCents: decimalToCents(row.opening_amount),
    expectedAmountCents: row.expected_amount === null ? undefined : decimalToCents(row.expected_amount),
    countedAmountCents: row.counted_amount === null ? undefined : decimalToCents(row.counted_amount),
    differenceAmountCents: row.difference_amount === null ? undefined : decimalToCents(row.difference_amount),
    differenceJustification: row.difference_justification ?? undefined,
    openedBy: row.opened_by,
    openedAt: row.opened_at,
    closedBy: row.closed_by ?? undefined,
    closedAt: row.closed_at ?? undefined,
  };
}

function decimalToCents(value: Prisma.Decimal): bigint {
  return BigInt(Math.round(Number(value) * 100));
}

function centsToDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export async function createPrismaFinancialCashSessionUow(): Promise<PrismaFinancialCashSessionUow> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaFinancialCashSessionUow(prisma);
}

