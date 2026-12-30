import { Prisma, type PrismaClient } from "@prisma/client";
import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { DUE_CIVIL_DATE } from "../financial-titles/financial-title-prisma.repository.js";
import { projectionAccess, projectionCents, projectionItemsFromRows, projectionMoney } from "./report.cash-flow.js";
import { ReportError, type CashFlowProjectionItemsQuery, type CashFlowProjectionItemsResult, type CashFlowProjectionQuery, type CashFlowProjectionRepositoryResult, type ProjectionAccount } from "./report.types.js";

function assertProjectionCurrency(currency: string, rows: readonly { currency: string }[]): void {
  if (rows.some((row) => row.currency !== currency)) {
    throw new ReportError(409, "REPORT_CURRENCY_MISMATCH", "currency_mismatch", "Moedas incompatíveis no relatório.");
  }
}

// Série e detalhe partilham EXATAMENTE a mesma redução de acesso e o mesmo predicado de pátio, para que
// itens e totais nunca diverjam (plano §5.1; DONO 21/12 ~18:45 #17: registro sem pátio só para quem vê
// a organização inteira — includeUnscoped, fail-closed).
async function projectionScope(tx: Prisma.TransactionClient, input: CashFlowProjectionQuery) {
  const [yards, rawAccounts, stamped] = await Promise.all([
    tx.yard.findMany({ where: { tenant_id: input.tenantId }, select: { id: true, branch_id: true, financial_account_id: true } }),
    tx.financialAccount.findMany({ where: { tenant_id: input.tenantId, is_active: true }, select: { id: true, currency: true, opening_balance: true, yard_links: { select: { yard_id: true } } } }),
    // Os carimbos identificam os pátios das contas e as moedas dos lançamentos que compõem o saldo.
    tx.financialEntry.groupBy({ by: ["account_id", "yard_id", "currency"], where: { tenant_id: input.tenantId, deleted_at: null }, _count: { _all: true } }),
  ]);
  const accounts: ProjectionAccount[] = rawAccounts.map((account) => ({
    id: account.id, currency: account.currency, openingBalance: account.opening_balance.toFixed(2),
    yardIds: [...new Set([...account.yard_links.map((link) => link.yard_id), ...yards.filter((yard) => yard.financial_account_id === account.id).map((yard) => yard.id), ...stamped.filter((row) => row.account_id === account.id).map((row) => row.yard_id)])],
  }));
  const access = projectionAccess(input, yards.map((yard) => ({ id: yard.id, branchId: yard.branch_id })), accounts);
  const balanceAccountIds = new Set(access.consolidated ? access.candidates.map((account) => account.id) : []);
  assertProjectionCurrency(input.currency, [
    ...access.candidates,
    ...stamped.filter((row) => balanceAccountIds.has(row.account_id)),
  ]);
  const selected = [...access.selected];
  const yardCondition = selected.length
    ? Prisma.sql`(yard_id = ANY(${selected}::uuid[]) ${access.includeUnscoped ? Prisma.sql`OR yard_id IS NULL` : Prisma.empty})`
    : access.includeUnscoped ? Prisma.sql`yard_id IS NULL` : Prisma.sql`FALSE`;
  return { accounts, access, balanceAccountIds, yardCondition };
}

/** A projeção consulta somas decimais no banco, em uma transação tenant/RLS. */
export function queryCashFlowProjection(client: PrismaClient, input: CashFlowProjectionQuery): Promise<CashFlowProjectionRepositoryResult> {
  return withTenantRls(client, input.tenantId, async (tx) => {
    const { accounts, access, balanceAccountIds, yardCondition } = await projectionScope(tx, input);
    const [titles, entries, accountFlows] = await Promise.all([
      tx.$queryRaw<Array<{ day: string; direction: string; currency: string; amount: Prisma.Decimal; count: bigint }>>(Prisma.sql`
        SELECT ${DUE_CIVIL_DATE} AS day,
               direction, currency, SUM(GREATEST(amount - paid_amount - abatement_amount, 0)) AS amount, COUNT(*) AS count
        FROM financial_titles
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL AND status NOT IN ('paid', 'cancelled')
          AND amount > paid_amount + abatement_amount AND ${DUE_CIVIL_DATE} <= ${input.to} AND ${yardCondition}
        GROUP BY 1, 2, 3
      `),
      input.from === input.today ? tx.$queryRaw<Array<{ direction: string; currency: string; amount: Prisma.Decimal }>>(Prisma.sql`
        SELECT direction, currency, SUM(amount) AS amount FROM financial_entries
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL
          AND (occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date = ${input.today}::date AND ${yardCondition}
          AND account_id = ANY(${accounts.map((account) => account.id)}::uuid[])
        GROUP BY direction, currency
      `) : Promise.resolve([]),
      balanceAccountIds.size ? tx.financialEntry.groupBy({
        by: ["account_id", "direction"],
        where: { tenant_id: input.tenantId, deleted_at: null, account_id: { in: [...balanceAccountIds] } },
        _sum: { amount: true },
      }) : Promise.resolve([]),
    ]);
    assertProjectionCurrency(input.currency, [...titles, ...entries]);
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

/**
 * B-LEG-M04-06 (06a, corte dos itens) — o detalhe consulta as LINHAS que explicam a série, sem agregar:
 * mesma transação tenant/RLS RepeatableRead, mesma redução de acesso (projectionScope) e mesmos predicados
 * canônicos da série (títulos pelo saldo restante até `to`; lançamentos confirmados só na data-base, em
 * contas ativas). A janela `[from, to]`, a ordenação e a paginação ficam na função pura partilhada com o
 * caminho de memória (projectionItemsFromRows), para que lista, `total` e `totalAmount` nunca diverjam.
 */
export function queryCashFlowProjectionItems(client: PrismaClient, input: CashFlowProjectionItemsQuery): Promise<CashFlowProjectionItemsResult> {
  return withTenantRls(client, input.tenantId, async (tx) => {
    const { accounts, yardCondition } = await projectionScope(tx, input);
    const [titles, entries] = await Promise.all([
      // `amount`/`paid_amount` crus: o saldo restante é subtraído UMA vez, na função pura partilhada com a
      // memória (projectionItemsFromRows) — a mesma âncora vale para os dois caminhos.
      tx.$queryRaw<Array<{ id: string; day: string; direction: string; amount: Prisma.Decimal; paid_amount: Prisma.Decimal; abatement_amount: Prisma.Decimal; currency: string; description: string | null; party_name: string }>>(Prisma.sql`
        SELECT id, ${DUE_CIVIL_DATE} AS day, direction, amount, paid_amount, abatement_amount, currency, description, party_name
        FROM financial_titles
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL AND status NOT IN ('paid', 'cancelled')
          AND amount > paid_amount + abatement_amount AND ${DUE_CIVIL_DATE} <= ${input.to} AND ${yardCondition}
      `),
      input.from === input.today ? tx.$queryRaw<Array<{ id: string; direction: string; amount: Prisma.Decimal; currency: string; description: string | null }>>(Prisma.sql`
        SELECT id, direction, amount, currency, description
        FROM financial_entries
        WHERE tenant_id = ${input.tenantId}::uuid AND deleted_at IS NULL
          AND (occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date = ${input.today}::date AND ${yardCondition}
          AND account_id = ANY(${accounts.map((account) => account.id)}::uuid[])
      `) : Promise.resolve([]),
    ]);
    assertProjectionCurrency(input.currency, [...titles, ...entries]);
    return projectionItemsFromRows(input, {
      titles: titles.map((row) => ({ id: row.id, yardId: null, dueDate: row.day, direction: row.direction, amount: row.amount.toFixed(2), paidAmount: row.paid_amount.toFixed(2), abatementAmount: row.abatement_amount.toFixed(2), currency: row.currency, status: "open", description: row.description, partyName: row.party_name })),
      entries: entries.map((row) => ({ id: row.id, accountId: "", yardId: null, occurredAt: new Date(`${input.today}T12:00:00Z`), direction: row.direction, amount: row.amount.toFixed(2), currency: row.currency, description: row.description })),
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
