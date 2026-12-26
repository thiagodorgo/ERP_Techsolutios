import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { linkedYardIdsTx } from "../financial-entries/financial-entry-prisma.repository.js";
import type { CashSessionTransaction, FinancialCashSessionUow } from "./financial-cash-session.repository.js";
import type {
  CashHistoryPerson,
  CashToReviewTotals,
  ClosedCashSessionRow,
  CounterBoardRow,
  OtherOpenSessionRow,
  YardCashMovementRow,
} from "./financial-cash-session.types.js";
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
        await this.tx.$queryRaw`
          SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid
          FOR NO KEY UPDATE /* cash-yard yard-lock */
        `;
        await this.tx.$queryRaw`
          SELECT id FROM financial_accounts WHERE tenant_id = ${tenantId}::uuid AND id = ${accountId}::uuid
          FOR NO KEY UPDATE /* cash-yard account-lock */
        `;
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
                 y.active AS yard_active,
                 a.name AS account_name,
                 a.is_active AS account_is_active,
                 s.id::text AS open_session_id,
                 s.opened_at AS open_session_opened_at,
                 s.opened_by::text AS open_session_opened_by,
                 round(s.opening_amount * 100)::bigint AS open_session_opening_cents,
                 prev.counted AS previous_counted_cents,
                 prev.closed_at AS previous_closed_at,
                 prev.closed_by::text AS previous_closed_by,
                 COALESCE(oth.items, '[]'::json) AS other_open_sessions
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
            LEFT JOIN LATERAL (
              SELECT round(cs.counted_amount * 100)::bigint AS counted, cs.closed_at, cs.closed_by
                FROM financial_cash_sessions cs
               WHERE cs.tenant_id = y.tenant_id AND cs.yard_id = y.id
                 AND cs.status = 'closed'
               ORDER BY cs.closed_at DESC NULLS LAST
               LIMIT 1
            ) prev ON true
            LEFT JOIN LATERAL (
              SELECT json_agg(jsonb_build_object(
                       'id', o.id::text, 'openedAt', o.opened_at::text, 'openedBy', o.opened_by::text,
                       'accountName', oa.name) ORDER BY o.opened_at DESC) AS items
                FROM financial_cash_sessions o
                LEFT JOIN financial_accounts oa ON oa.tenant_id = o.tenant_id AND oa.id = o.account_id
               WHERE o.tenant_id = y.tenant_id AND o.yard_id = y.id
                 AND o.status = 'open'
                 AND o.account_id IS DISTINCT FROM y.financial_account_id
            ) oth ON true
           WHERE y.tenant_id = ${tenantId}::uuid
             AND (y.active OR s.id IS NOT NULL OR oth.items IS NOT NULL) -- pátio desativado só aparece enquanto tiver caixa a fechar
           ${scopeFilter}
           ORDER BY y.name, y.id
        `;
        return rows.map((row) => ({
          yardId: row.yard_id,
          yardName: row.yard_name,
          accountName: row.account_name,
          accountIsActive: row.account_is_active,
          yardActive: row.yard_active,
          openSessionId: row.open_session_id,
          openSessionOpenedAt: row.open_session_opened_at,
          openSessionOpenedBy: row.open_session_opened_by,
          openSessionOpeningCents: row.open_session_opening_cents,
          previousCountedCents: row.previous_counted_cents,
          previousClosedAt: row.previous_closed_at,
          previousClosedBy: row.previous_closed_by,
          otherOpenSessions: readOtherOpenSessions(row.other_open_sessions),
        }));
      },
      findReceiptRows: async (tenantId, cashSessionId, limit, offset) => {
        const rows = await this.tx.$queryRaw<Array<CounterReceiptSqlRow>>`
          SELECT e.id::text AS id,
                 round((CASE WHEN e.direction = 'out' THEN -e.amount ELSE e.amount END) * 100)::bigint AS amount_cents,
                 e.occurred_at AS occurred_at,
                 COALESCE(e.created_by::text, '') AS created_by,
                 CASE
                   WHEN e.direction = 'out' AND e.reversal_of IS NULL THEN 'other_out'
                   WHEN ${IS_SETTLEMENT} THEN 'settlement'
                   ELSE 'other'
                 END AS origin
            ${CASH_ENTRIES}
           WHERE e.tenant_id = ${tenantId}::uuid AND e.cash_session_id = ${cashSessionId}::uuid
             AND e.payment_method = 'cash' AND e.deleted_at IS NULL
           ORDER BY e.occurred_at, e.id
           LIMIT ${limit} OFFSET ${offset}
        `;
        return rows.map((row) => ({
          id: row.id,
          amountCents: row.amount_cents,
          occurredAt: row.occurred_at,
          createdBy: row.created_by,
          origin: row.origin === "settlement" ? ("settlement" as const) : row.origin === "other_out" ? ("other_out" as const) : ("other" as const),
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
                 count(*)::int AS receipt_total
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
      sumDayByMethod: async (tenantId, yardIds, start, end) => {
        if (yardIds !== null && yardIds.length === 0) return new Map();
        const rows = await this.tx.$queryRaw<Array<{ method: string; received_cents: bigint }>>`
          SELECT e.payment_method AS method,
                 COALESCE(round(sum(CASE WHEN e.direction = 'out' THEN -e.amount ELSE e.amount END)
                                  FILTER (WHERE ims.id IS NOT NULL OR sr.id IS NOT NULL) * 100), 0)::bigint AS received_cents
            ${movementRows(tenantId, yardIds, start, end)}
           GROUP BY e.payment_method
        `;
        return new Map(rows.map((row) => [row.method, row.received_cents]));
      },
      findDayRows: async (tenantId, yardIds, start, end, filter, limit, offset) => {
        if (yardIds !== null && yardIds.length === 0) return { rows: [], total: 0 };
        const methodFilter = filter.method === undefined ? Prisma.empty : Prisma.sql`AND e.payment_method = ${filter.method}`;
        const searchFilter =
          filter.search === undefined || filter.search === ""
            ? Prisma.empty
            : Prisma.sql`AND p.vehicle_plate ILIKE ${`%${filter.search}%`}`;
        const rows = await this.tx.$queryRaw<Array<MovementSqlRow>>`
          SELECT e.id::text AS id,
                 e.created_at AS at,
                 e.yard_id::text AS yard_id,
                 e.payment_method AS method,
                 round((CASE WHEN e.direction = 'out' THEN -e.amount ELSE e.amount END) * 100)::bigint AS amount_cents,
                 COALESCE(e.created_by::text, '') AS created_by,
                 CASE
                   WHEN ims.id IS NOT NULL THEN 'settlement'
                   WHEN sr.id IS NOT NULL THEN 'reversal'
                   WHEN e.direction = 'in' THEN 'other_in'
                   ELSE 'other_out'
                 END AS kind,
                 (e.payment_method = 'cash' AND e.cash_session_id IS NOT NULL) AS in_drawer,
                 ims.paid_at AS paid_on,
                 ims.process_id::text AS process_id,
                 ims.id::text AS receipt_id,
                 p.yard_id::text AS process_yard_id,
                 p.vehicle_plate AS plate,
                 p.vehicle_model AS model
            ${movementRows(tenantId, yardIds, start, end)}
            ${methodFilter}
            ${searchFilter}
           ORDER BY e.created_at DESC, e.id DESC
           LIMIT ${limit} OFFSET ${offset}
        `;
        const total = await this.countDayRows(tenantId, yardIds, start, end, methodFilter, searchFilter);
        return { rows: rows.map(mapMovementRow), total };
      },
      findClosedSessions: async (tenantId, yardIds, filter, limit, offset) => {
        if (yardIds !== null && yardIds.length === 0) return { rows: [], total: 0 };
        const from = filter.from ?? new Date(0);
        const to = filter.to ?? new Date(8640000000000000);
        const yardFilter = filter.yardId === undefined ? Prisma.empty : Prisma.sql`AND cs.yard_id = ${filter.yardId}::uuid`;
        const personFilter =
          filter.personId === undefined ? Prisma.empty : Prisma.sql`AND (cs.opened_by = ${filter.personId}::uuid OR cs.closed_by = ${filter.personId}::uuid)`;
        const reviewFilter =
          filter.onlyToReview === true ? Prisma.sql`AND cs.difference_amount IS NOT NULL AND cs.difference_amount <> 0` : Prisma.empty;
        const rows = await this.tx.$queryRaw<Array<ClosedCashSessionSqlRow>>`
          SELECT cs.id::text AS id,
                 cs.yard_id::text AS yard_id,
                 y.name AS yard_name,
                 a.name AS account_name,
                 round(cs.opening_amount * 100)::bigint AS opening_cents,
                 round(cs.expected_amount * 100)::bigint AS expected_cents,
                 round(cs.counted_amount * 100)::bigint AS counted_cents,
                 round(cs.difference_amount * 100)::bigint AS difference_cents,
                 cs.difference_justification AS difference_justification,
                 cs.opened_by::text AS opened_by,
                 cs.opened_at AS opened_at,
                 cs.closed_by::text AS closed_by,
                 cs.closed_at AS closed_at,
                 prev.counted AS previous_counted_cents
            ${historyRows(tenantId, yardIds)}
           AND cs.closed_at >= ${from} AND cs.closed_at < ${to}
            ${yardFilter}
            ${personFilter}
            ${reviewFilter}
           ORDER BY cs.closed_at DESC, cs.id DESC
           LIMIT ${limit} OFFSET ${offset}
        `;
        const total = await this.countClosedSessions(tenantId, yardIds, from, to, yardFilter, personFilter, reviewFilter);
        return {
          rows: rows.map((row) => ({
            id: row.id,
            yardId: row.yard_id,
            yardName: row.yard_name,
            accountName: row.account_name,
            openingCents: row.opening_cents,
            expectedCents: row.expected_cents,
            countedCents: row.counted_cents,
            differenceCents: row.difference_cents,
            differenceJustification: row.difference_justification,
            openedBy: row.opened_by,
            openedAt: row.opened_at,
            closedBy: row.closed_by,
            closedAt: row.closed_at,
            previousCountedCents: row.previous_counted_cents,
          })),
          total,
        };
      },
      findHistoryPeople: async (tenantId, yardIds, from, to) => {
        if (yardIds !== null && yardIds.length === 0) return [];
        const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND cs.yard_id = ANY(${uuidList(yardIds)}::uuid[])`;
        const rows = await this.tx.$queryRaw<Array<{ id: string; name: string }>>`
          SELECT DISTINCT u.id::text AS id, u.name AS name
            FROM financial_cash_sessions cs
            JOIN users u ON u.tenant_id = cs.tenant_id AND u.id = COALESCE(cs.closed_by, cs.opened_by)
           WHERE cs.tenant_id = ${tenantId}::uuid
             ${yardFilter}
             AND cs.status = 'closed'
             AND cs.closed_at >= ${from} AND cs.closed_at < ${to}
             AND COALESCE(cs.closed_by, cs.opened_by) IS NOT NULL
           ORDER BY u.name, u.id::text`;
        return rows;
      },
      sumToReview: async (tenantId, yardIds, since) => {
        if (yardIds !== null && yardIds.length === 0) return { count: 0, shortCents: 0n, overCents: 0n };
        const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND cs.yard_id = ANY(${uuidList(yardIds)}::uuid[])`;
        const rows = await this.tx.$queryRaw<Array<{ count: number; short_cents: bigint; over_cents: bigint }>>`
          SELECT count(*)::int AS count,
                 COALESCE(round(sum(CASE WHEN cs.difference_amount < 0 THEN -cs.difference_amount END) * 100), 0)::bigint AS short_cents,
                 COALESCE(round(sum(CASE WHEN cs.difference_amount > 0 THEN cs.difference_amount END) * 100), 0)::bigint AS over_cents
            FROM financial_cash_sessions cs
           WHERE cs.tenant_id = ${tenantId}::uuid
             ${yardFilter}
             AND cs.status = 'closed'
             AND cs.closed_at >= ${since}
             AND cs.difference_amount IS NOT NULL
             AND cs.difference_amount <> 0
        `;
        return { count: rows[0]?.count ?? 0, shortCents: rows[0]?.short_cents ?? 0n, overCents: rows[0]?.over_cents ?? 0n };
      },
    };
  }

  private async countDayRows(
    tenantId: string,
    yardIds: readonly string[] | null,
    start: Date,
    end: Date,
    methodFilter: Prisma.Sql,
    searchFilter: Prisma.Sql,
  ): Promise<number> {
    const rows = await this.tx.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total
      ${movementRows(tenantId, yardIds, start, end)}
      ${methodFilter}
      ${searchFilter}
    `;
    return rows[0]?.total ?? 0;
  }

  private async countClosedSessions(
    tenantId: string,
    yardIds: readonly string[] | null,
    from: Date,
    to: Date,
    yardFilter: Prisma.Sql,
    personFilter: Prisma.Sql,
    reviewFilter: Prisma.Sql,
  ): Promise<number> {
    const rows = await this.tx.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total
      ${historyRows(tenantId, yardIds)}
     AND cs.closed_at >= ${from} AND cs.closed_at < ${to}
      ${yardFilter}
      ${personFilter}
      ${reviewFilter}
    `;
    return rows[0]?.total ?? 0;
  }
}

type CashRow = Prisma.FinancialCashSessionGetPayload<Record<string, never>>;

// Quitação do pátio: o título do lançamento, ou o do lançamento que ele estorna, nasceu de um processo.
const CASH_ENTRIES = Prisma.sql`FROM financial_entries e
            LEFT JOIN financial_entries original ON original.tenant_id = e.tenant_id AND original.id = e.reversal_of
            LEFT JOIN financial_titles t ON t.tenant_id = e.tenant_id AND t.id = COALESCE(e.title_id, original.title_id)`;
const IS_SETTLEMENT = Prisma.sql`(t.source_type IS NOT DISTINCT FROM 'impound_process')`;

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
  yard_active: boolean;
  account_name: string | null;
  account_is_active: boolean | null;
  open_session_id: string | null;
  open_session_opened_at: Date | null;
  open_session_opened_by: string | null;
  open_session_opening_cents: bigint | null;
  previous_counted_cents: bigint | null;
  previous_closed_at: Date | null;
  previous_closed_by: string | null;
  other_open_sessions: unknown;
};

type OtherOpenSessionSqlRow = {
  id: string;
  openedAt: string;
  openedBy: string | null;
  accountName: string | null;
};

type CounterReceiptSqlRow = {
  id: string;
  amount_cents: bigint;
  occurred_at: Date;
  created_by: string;
  origin: string;
};

type MovementSqlRow = {
  id: string;
  at: Date;
  yard_id: string;
  method: string;
  amount_cents: bigint;
  created_by: string;
  kind: string;
  in_drawer: boolean;
  paid_on: Date | null;
  process_id: string | null;
  receipt_id: string | null;
  process_yard_id: string | null;
  plate: string | null;
  model: string | null;
};

type ClosedCashSessionSqlRow = {
  id: string;
  yard_id: string;
  yard_name: string;
  account_name: string | null;
  opening_cents: bigint;
  expected_cents: bigint | null;
  counted_cents: bigint | null;
  difference_cents: bigint | null;
  difference_justification: string | null;
  opened_by: string;
  opened_at: Date;
  closed_by: string | null;
  closed_at: Date | null;
  previous_counted_cents: bigint | null;
};

function mapMovementRow(row: MovementSqlRow): YardCashMovementRow {
  return {
    id: row.id,
    at: row.at,
    yardId: row.yard_id,
    method: row.method,
    amountCents: row.amount_cents,
    createdBy: row.created_by,
    kind: row.kind as YardCashMovementRow["kind"],
    inDrawer: row.in_drawer,
    paidOn: row.paid_on,
    processId: row.process_id,
    receiptId: row.receipt_id,
    processYardId: row.process_yard_id,
    plate: row.plate,
    model: row.model,
  };
}

function readOtherOpenSessions(value: unknown): OtherOpenSessionRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const row = item as Partial<OtherOpenSessionSqlRow>;
      if (typeof row?.id !== "string" || typeof row?.openedAt !== "string") return undefined;
      const openedAt = new Date(row.openedAt);
      if (Number.isNaN(openedAt.getTime())) return undefined;
      return {
        id: row.id,
        openedAt,
        openedBy: typeof row.openedBy === "string" ? row.openedBy : null,
        accountName: typeof row.accountName === "string" ? row.accountName : null,
      } satisfies OtherOpenSessionRow;
    })
    .filter((row): row is OtherOpenSessionRow => row !== undefined);
}

/** `'{a,b,c}'` — literal de array do Postgres para `ANY(...)::uuid[]`. */
function uuidList(ids: readonly string[]): string {
  return `{${[...new Set(ids)].join(",")}}`;
}

/** Dia do registro (DAY_IS_REGISTRATION): a linha conta no dia em que foi registrada, no fuso de negócio. */
function dayRows(start: Date, end: Date): Prisma.Sql {
  const DAY_ROWS = Prisma.sql`e.created_at >= ${start} AND e.created_at < ${end}`; // DAY_IS_REGISTRATION
  return DAY_ROWS;
}

/** B-PAGINA-DO-CAIXA F1 — o FROM comum do movimento do dia: quitações (ims), estornos (sr) e o resto em dinheiro. */
function movementRows(tenantId: string, yardIds: readonly string[] | null, start: Date, end: Date): Prisma.Sql {
  const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND e.yard_id = ANY(${uuidList(yardIds)}::uuid[]) -- MOVEMENTS_YARD_FILTER`;
  return Prisma.sql`
            FROM financial_entries e
            LEFT JOIN impound_manual_settlements ims ON ims.tenant_id = e.tenant_id AND ims.entry_id = e.id
            LEFT JOIN impound_settlement_reversals sr ON sr.tenant_id = e.tenant_id AND sr.counter_entry_id = e.id
            LEFT JOIN impound_processes p ON p.tenant_id = e.tenant_id AND p.id = COALESCE(ims.process_id, sr.process_id)
           WHERE e.tenant_id = ${tenantId}::uuid
             ${yardFilter}
             AND ${dayRows(start, end)}
             AND e.deleted_at IS NULL
             AND (ims.id IS NOT NULL OR sr.id IS NOT NULL OR (e.cash_session_id IS NOT NULL AND e.payment_method = 'cash'))
`;
}

/** B-PAGINA-DO-CAIXA F1 — o FROM comum do histórico: todo caixa fechado do pátio, com o contado do anterior. */
function historyRows(tenantId: string, yardIds: readonly string[] | null): Prisma.Sql {
  const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND cs.yard_id = ANY(${uuidList(yardIds)}::uuid[]) -- HISTORY_YARD_FILTER`;
  return Prisma.sql`
            FROM financial_cash_sessions cs
            LEFT JOIN yards y ON y.tenant_id = cs.tenant_id AND y.id = cs.yard_id
            LEFT JOIN financial_accounts a ON a.tenant_id = cs.tenant_id AND a.id = cs.account_id
            LEFT JOIN LATERAL (
              SELECT round(prev.counted_amount * 100)::bigint AS counted
                FROM financial_cash_sessions prev
               WHERE prev.tenant_id = cs.tenant_id AND prev.yard_id = cs.yard_id
                 AND prev.status = 'closed' AND prev.closed_at < cs.closed_at
               ORDER BY prev.closed_at DESC NULLS LAST LIMIT 1
            ) prev ON true
           WHERE cs.tenant_id = ${tenantId}::uuid
             ${yardFilter}
             AND cs.status = 'closed' -- HISTORY_BY_YARD
`;
}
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

