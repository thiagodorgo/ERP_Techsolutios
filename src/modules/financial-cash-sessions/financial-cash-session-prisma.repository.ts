import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { linkedYardIdsTx } from "../financial-entries/financial-entry-prisma.repository.js";
import type { CashSessionTransaction, FinancialCashSessionUow } from "./financial-cash-session.repository.js";
import type { FinancialCashSession } from "./financial-cash-session.types.js";

export class PrismaFinancialCashSessionUow implements FinancialCashSessionUow {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(tenantId: string, work: (ctx: CashSessionTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, async (tx) => work(new PrismaCashSessionRepository(tx).context()));
  }
}

/**
 * As leituras e escritas do caixa. Nasce só dentro do `withTenantRls` de `run`, já ligada à transação que fixou a
 * organização: é isso que a guarda dos acessos prova, e por isso não é uma função que recebe a transação de quem chama.
 */
class PrismaCashSessionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  context(): CashSessionTransaction {
    return {
      canAccessYard: async (tenantId, userId, yardId) =>
        canAccessRequiredYard(await readEffectiveReachInTx(this.tx, { tenantId, userId }), yardId),
      findLinkedAccount: async (tenantId, accountId, yardId) => {
        if (!(await linkedYardIdsTx(this.tx, tenantId, accountId)).includes(yardId)) return undefined;
        const account = await this.tx.financialAccount.findFirst({ where: { tenant_id: tenantId, id: accountId }, select: { is_active: true } });
        return account ? { isActive: account.is_active } : undefined;
      },
      findCurrent: async (tenantId, yardId, accountId) => {
        const row = await this.tx.financialCashSession.findFirst({ where: { tenant_id: tenantId, yard_id: yardId, account_id: accountId, status: "open" } });
        return row ? map(row) : undefined;
      },
      findOpenForUpdate: async (tenantId, cashSessionId) => {
        const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM financial_cash_sessions
           WHERE tenant_id = ${tenantId}::uuid AND id = ${cashSessionId}::uuid AND status = 'open'
           FOR UPDATE
        `;
        if (rows.length !== 1) return undefined;
        const row = await this.tx.financialCashSession.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: cashSessionId } } });
        return row ? map(row) : undefined;
      },
      create: async (input) => {
        try {
          return map(
            await this.tx.financialCashSession.create({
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
        const rows = await this.tx.$queryRaw<Array<{ inflow_cents: bigint; outflow_cents: bigint }>>`
          SELECT COALESCE(round(sum(amount) FILTER (WHERE direction = 'in') * 100), 0)::bigint AS inflow_cents,
                 COALESCE(round(sum(amount) FILTER (WHERE direction = 'out') * 100), 0)::bigint AS outflow_cents
            FROM financial_entries
           WHERE tenant_id = ${tenantId}::uuid AND cash_session_id = ${cashSessionId}::uuid
             AND payment_method = 'cash' AND deleted_at IS NULL
        `;
        return { inflowCents: rows[0]?.inflow_cents ?? 0n, outflowCents: rows[0]?.outflow_cents ?? 0n };
      },
      close: async (tenantId, input) => {
        const row = await this.tx.financialCashSession.update({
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
      resolveScopeYards: async (tenantId, userId) => {
        const scope = await readEffectiveReachInTx(this.tx, { tenantId, userId });
        return { organizationWide: scope.organizationWide, yardIds: [...scope.yardIds] };
      },
      findYardForCounter: async (tenantId, yardId) => {
        const yard = await this.tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId, active: true }, select: { name: true, financial_account_id: true } });
        return yard ? { name: yard.name, financialAccountId: yard.financial_account_id } : undefined;
      },
      findAccountForCounter: async (tenantId, accountId) => {
        const account = await this.tx.financialAccount.findFirst({ where: { tenant_id: tenantId, id: accountId }, select: { name: true, is_active: true } });
        return account ? { name: account.name, isActive: account.is_active } : undefined;
      },
      findSessionWithYard: async (tenantId, cashSessionId) => {
        const row = await this.tx.financialCashSession.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: cashSessionId } } });
        if (!row) return undefined;
        const yard = await this.tx.yard.findFirst({ where: { tenant_id: tenantId, id: row.yard_id }, select: { financial_account_id: true } });
        return { session: map(row), yardFinancialAccountId: yard?.financial_account_id ?? null };
      },
      findUserNames: async (tenantId, userIds) => {
        const ids = [...new Set(userIds.filter((id) => id !== ""))];
        if (ids.length === 0) return new Map<string, string>();
        const users = await this.tx.user.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, name: true } });
        return new Map(users.map((user) => [user.id, user.name]));
      },
      findBoardRows: async (tenantId, yardFilter) => {
        if (yardFilter !== null && yardFilter.length === 0) return [];
        const scopeFilter =
          yardFilter === null ? Prisma.empty : Prisma.sql`AND y.id IN (${Prisma.join(yardFilter.map((yardId) => Prisma.sql`${yardId}::uuid`))})`;
        const rows = await this.tx.$queryRaw<Array<CounterBoardSqlRow>>`
          SELECT y.id::text AS yard_id,
                 y.name AS yard_name,
                 a.name AS account_name,
                 a.is_active AS account_is_active,
                 s.id::text AS open_session_id,
                 s.opened_at AS open_session_opened_at,
                 s.opened_by::text AS open_session_opened_by,
                 round(s.opening_amount * 100)::bigint AS open_session_opening_cents
            FROM yards y
            LEFT JOIN financial_accounts a ON a.tenant_id = y.tenant_id AND a.id = y.financial_account_id
            LEFT JOIN LATERAL (
              SELECT cs.id, cs.opened_at, cs.opened_by, cs.opening_amount
                FROM financial_cash_sessions cs
               WHERE cs.tenant_id = y.tenant_id AND cs.yard_id = y.id
               -- E2_STAYS_OPEN_ACROSS_DAYS
                 AND cs.status = 'open'
                 AND cs.account_id = y.financial_account_id
               ORDER BY cs.opened_at DESC
               LIMIT 1
            ) s ON true
           WHERE y.tenant_id = ${tenantId}::uuid
             AND (y.active OR s.id IS NOT NULL) -- pátio desativado só aparece enquanto tiver caixa a fechar
           ${scopeFilter}
           ORDER BY y.name, y.id
        `;
        return rows.map((row) => ({
          yardId: row.yard_id,
          yardName: row.yard_name,
          accountName: row.account_name,
          accountIsActive: row.account_is_active,
          openSessionId: row.open_session_id,
          openSessionOpenedAt: row.open_session_opened_at,
          openSessionOpenedBy: row.open_session_opened_by,
          openSessionOpeningCents: row.open_session_opening_cents,
        }));
      },
      findReceiptRows: async (tenantId, cashSessionId, limit, offset) => {
        const rows = await this.tx.$queryRaw<Array<CounterReceiptSqlRow>>`
          SELECT e.id::text AS id,
                 round((CASE WHEN e.direction = 'out' THEN -e.amount ELSE e.amount END) * 100)::bigint AS amount_cents,
                 e.occurred_at AS occurred_at,
                 COALESCE(e.created_by::text, '') AS created_by,
                 CASE WHEN ${IS_SETTLEMENT} THEN 'settlement' ELSE 'other' END AS origin
            ${CASH_ENTRIES}
           WHERE e.tenant_id = ${tenantId}::uuid AND e.cash_session_id = ${cashSessionId}::uuid
             AND e.payment_method = 'cash' AND e.deleted_at IS NULL
             AND ${IS_RECEIPT}
           ORDER BY e.occurred_at, e.id
           LIMIT ${limit} OFFSET ${offset}
        `;
        return rows.map((row) => ({
          id: row.id,
          amountCents: row.amount_cents,
          occurredAt: row.occurred_at,
          createdBy: row.created_by,
          origin: row.origin === "settlement" ? ("settlement" as const) : ("other" as const),
        }));
      },
      sumSessionFlows: async (tenantId, cashSessionIds) => {
        if (cashSessionIds.length === 0) return new Map();
        const rows = await this.tx.$queryRaw<Array<SessionFlowsSqlRow>>`
          SELECT e.cash_session_id::text AS cash_session_id,
                 COALESCE(round(sum(e.amount) FILTER (WHERE e.direction = 'in') * 100), 0)::bigint AS inflow_cents,
                 COALESCE(round(sum(e.amount) FILTER (WHERE e.direction = 'out') * 100), 0)::bigint AS outflow_cents,
                 COALESCE(round(sum(e.amount) FILTER (WHERE e.direction = 'in' AND NOT ${IS_SETTLEMENT}) * 100), 0)::bigint AS other_inflow_cents,
                 COALESCE(round(sum(e.amount) FILTER (WHERE e.direction = 'out' AND NOT ${IS_SETTLEMENT}) * 100), 0)::bigint AS other_outflow_cents,
                 count(*) FILTER (WHERE ${IS_RECEIPT})::int AS receipt_total
            ${CASH_ENTRIES}
           WHERE e.tenant_id = ${tenantId}::uuid
             AND e.cash_session_id IN (${Prisma.join(cashSessionIds.map((id) => Prisma.sql`${id}::uuid`))})
             AND e.payment_method = 'cash' AND e.deleted_at IS NULL
           GROUP BY e.cash_session_id
        `;
        return new Map(
          rows.map((row) => [
            row.cash_session_id,
            {
              inflowCents: row.inflow_cents,
              outflowCents: row.outflow_cents,
              otherInflowCents: row.other_inflow_cents,
              otherOutflowCents: row.other_outflow_cents,
              receiptTotal: row.receipt_total,
            },
          ]),
        );
      },
    };
  }
}

type CashRow = Prisma.FinancialCashSessionGetPayload<Record<string, never>>;

// Quitação do pátio: o título do lançamento, ou o do lançamento que ele estorna, nasceu de um processo.
const CASH_ENTRIES = Prisma.sql`FROM financial_entries e
            LEFT JOIN financial_entries original ON original.tenant_id = e.tenant_id AND original.id = e.reversal_of
            LEFT JOIN financial_titles t ON t.tenant_id = e.tenant_id AND t.id = COALESCE(e.title_id, original.title_id)`;
const IS_SETTLEMENT = Prisma.sql`(t.source_type IS NOT DISTINCT FROM 'impound_process')`;
const IS_RECEIPT = Prisma.sql`(e.direction = 'in' OR e.reversal_of IS NOT NULL)`;

type SessionFlowsSqlRow = {
  cash_session_id: string;
  inflow_cents: bigint;
  outflow_cents: bigint;
  other_inflow_cents: bigint;
  other_outflow_cents: bigint;
  receipt_total: number;
};

type CounterBoardSqlRow = {
  yard_id: string;
  yard_name: string;
  account_name: string | null;
  account_is_active: boolean | null;
  open_session_id: string | null;
  open_session_opened_at: Date | null;
  open_session_opened_by: string | null;
  open_session_opening_cents: bigint | null;
};

type CounterReceiptSqlRow = {
  id: string;
  amount_cents: bigint;
  occurred_at: Date;
  created_by: string;
  origin: string;
};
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

