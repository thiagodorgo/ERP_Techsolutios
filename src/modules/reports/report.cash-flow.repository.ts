import { Prisma, type PrismaClient } from "@prisma/client";
import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { DUE_CIVIL_DATE } from "../financial-titles/financial-title-prisma.repository.js";
import { projectionAccess, projectionCents, projectionMoney } from "./report.cash-flow.js";
import { ReportError, type CashFlowProjectionQuery, type CashFlowProjectionRepositoryResult, type ProjectionAccount } from "./report.types.js";

/** A projeção consulta somas decimais no banco, em uma transação tenant/RLS. */
export function queryCashFlowProjection(client: PrismaClient, input: CashFlowProjectionQuery): Promise<CashFlowProjectionRepositoryResult> {
  return withTenantRls(client, input.tenantId, async (tx) => {
    const [yards, rawAccounts, stamped] = await Promise.all([
      tx.yard.findMany({ where: { tenant_id: input.tenantId }, select: { id: true, branch_id: true, financial_account_id: true } }),
      tx.financialAccount.findMany({ where: { tenant_id: input.tenantId, is_active: true }, select: { id: true, currency: true, opening_balance: true, yard_links: { select: { yard_id: true } } } }),
      // COUNT, não soma: basta saber se a conta contém lançamento de pátio fora do alcance.
      tx.financialEntry.groupBy({ by: ["account_id", "yard_id"], where: { tenant_id: input.tenantId, deleted_at: null }, _count: { _all: true } }),
    ]);
    const accounts: ProjectionAccount[] = rawAccounts.map((account) => ({
      id: account.id, currency: account.currency, openingBalance: account.opening_balance.toFixed(2),
      yardIds: [...new Set([...account.yard_links.map((link) => link.yard_id), ...yards.filter((yard) => yard.financial_account_id === account.id).map((yard) => yard.id), ...stamped.filter((row) => row.account_id === account.id).map((row) => row.yard_id)])],
    }));
    const access = projectionAccess(input, yards.map((yard) => ({ id: yard.id, branchId: yard.branch_id })), accounts);
    const selected = [...access.selected];
    const yardCondition = selected.length
      ? Prisma.sql`(yard_id = ANY(${selected}::uuid[]) ${access.includeUnscoped ? Prisma.sql`OR yard_id IS NULL` : Prisma.empty})`
      : access.includeUnscoped ? Prisma.sql`yard_id IS NULL` : Prisma.sql`FALSE`;
    const [titles, entries, accountFlows] = await Promise.all([
      tx.$queryRaw<Array<{ day: string; direction: string; currency: string; amount: Prisma.Decimal; count: bigint }>>(Prisma.sql`
        SELECT ${DUE_CIVIL_DATE} AS day,
               direction, currency, SUM(GREATEST(amount - paid_amount, 0)) AS amount, COUNT(*) AS count
        FROM financial_titles
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL AND status NOT IN ('paid', 'cancelled')
          AND amount > paid_amount AND ${DUE_CIVIL_DATE} <= ${input.to} AND ${yardCondition}
        GROUP BY 1, 2, 3
      `),
      input.from === input.today ? tx.$queryRaw<Array<{ direction: string; currency: string; amount: Prisma.Decimal }>>(Prisma.sql`
        SELECT direction, currency, SUM(amount) AS amount FROM financial_entries
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL
          AND (occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date = ${input.today}::date AND ${yardCondition}
          AND account_id = ANY(${accounts.map((account) => account.id)}::uuid[])
        GROUP BY direction, currency
      `) : Promise.resolve([]),
      access.consolidated && access.candidates.length ? tx.financialEntry.groupBy({
        by: ["account_id", "direction", "currency"],
        where: { tenant_id: input.tenantId, deleted_at: null, account_id: { in: access.candidates.map((account) => account.id) } },
        _sum: { amount: true },
      }) : Promise.resolve([]),
    ]);
    if ([...access.candidates, ...titles, ...entries, ...accountFlows].some((row) => row.currency !== input.currency)) {
      throw new ReportError(409, "REPORT_CURRENCY_MISMATCH", "currency_mismatch", "Moedas incompatíveis no relatório.");
    }
    let balance = 0n;
    if (access.consolidated) {
      for (const account of access.candidates) balance += projectionCents(account.openingBalance);
      for (const flow of accountFlows) {
        if (flow.direction !== "in" && flow.direction !== "out") throw new Error("invalid_entry_direction");
        balance += (flow.direction === "in" ? 1n : -1n) * projectionCents(flow._sum.amount?.toFixed(2) ?? "0.00");
      }
    }
    return {
      consolidated: access.consolidated, openingConfirmedBalance: access.consolidated ? projectionMoney(balance) : null,
      titles: titles.map((row) => ({ id: "", yardId: null, dueDate: row.day, direction: row.direction, amount: row.amount.toFixed(2), paidAmount: "0.00", currency: row.currency, status: "open", count: Number(row.count) })),
      entries: entries.map((row) => ({ id: "", accountId: "", yardId: null, occurredAt: new Date(`${input.today}T12:00:00Z`), direction: row.direction, amount: row.amount.toFixed(2), currency: row.currency })),
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
