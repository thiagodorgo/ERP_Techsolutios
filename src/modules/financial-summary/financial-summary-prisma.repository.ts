import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readAccountReachInTx, readFinancialScopeInTx } from "../financial-entries/financial-entry-prisma.repository.js";
import { financialYardSlice } from "../financial-entries/financial-yard-scope.js";
import { computeFinancialSummary, type AccountBalanceRow, type TitleRow } from "./financial-summary.compute.js";
import type { FinancialSummary, FinancialSummaryInput } from "./financial-summary.types.js";
import type { FinancialSummaryRepository } from "./financial-summary.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// Carrega as projeções (título/lançamento/cheque/conta+saldo) do tenant dentro da RLS e delega ao MESMO compute
// PURO do InMemory → paridade garantida. Varredura completa (data set de dashboard); otimização por agregados
// SQL fica como P-Ω4-8-SUMMARY-SCALE. NB: as somas de dinheiro são feitas no compute (JS) sobre Decimal→Number,
// coerente com todos os módulos financeiros (roundMoney a 2 casas).
export class PrismaFinancialSummaryRepository implements FinancialSummaryRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async getSummary(input: FinancialSummaryInput): Promise<FinancialSummary> {
    const { tenantId, now, yardIds, reach: inputReach } = input;

    const [titles, entries, cheques, accounts, entryBalances] = await Promise.all([
      this.client.financialTitle.findMany({
        where: { tenant_id: tenantId, deleted_at: null, ...(yardIds !== undefined ? { yard_id: { in: [...yardIds] } } : {}) },
        select: {
          id: true, direction: true, status: true, amount: true, paid_amount: true, abatement_amount: true,
          due_date: true, party_name: true, created_at: true, source_type: true, competencia: true,
        },
      }),
      this.client.financialEntry.findMany({
        where: { tenant_id: tenantId, deleted_at: null, ...(yardIds !== undefined ? { yard_id: { in: [...yardIds] } } : {}) },
        select: {
          id: true, direction: true, amount: true, competencia: true, payment_method: true,
          reversal_of: true, cash_out_request: { select: { kind: true } },
        },
      }),
      this.client.cheque.findMany({
        where: { tenant_id: tenantId, deleted_at: null, ...(yardIds !== undefined ? { yard_id: { in: [...yardIds] } } : {}) },
        select: { direction: true, status: true, amount: true, title_id: true },
      }),
      this.client.financialAccount.findMany({
        where: { tenant_id: tenantId, is_active: true },
        select: { id: true, currency: true, opening_balance: true },
        orderBy: { created_at: "asc" }, // ordem estável → currency = a da 1ª conta é determinística
      }),
      this.client.financialEntry.groupBy({
        by: ["account_id", "direction"],
        where: { tenant_id: tenantId, deleted_at: null, ...(yardIds !== undefined ? { yard_id: { in: [...yardIds] } } : {}) },
        _sum: { amount: true },
      }),
    ]);

    // Mapa account_id → {inflow, outflow} das somas agrupadas de lançamento.
    const flowByAccount = new Map<string, { inflow: number; outflow: number }>();
    for (const row of entryBalances) {
      const bucket = flowByAccount.get(row.account_id) ?? { inflow: 0, outflow: 0 };
      const amount = row._sum.amount ? Number(row._sum.amount) : 0;
      if (row.direction === "in") bucket.inflow += amount;
      else if (row.direction === "out") bucket.outflow += amount;
      flowByAccount.set(row.account_id, bucket);
    }

    // B-SEG-FINANCEIRO-PATIO (§4.4-2) — o caixa soma só contas vistas por inteiro. Sem `reach` (organização inteira),
    // o conjunto default tem TODAS as contas e o painel do grupo — que lê este repositório sem recorte — não muda.
    const reach = inputReach ?? { organizationWide: true, reachable: new Set(), consolidated: new Set(accounts.map((account) => account.id)) };
    const visibleAccounts = accounts.filter((account) => reach.consolidated.has(account.id)); // caixa inteiro
    const cashConsolidated = visibleAccounts.length === accounts.length;

    const accountRows: AccountBalanceRow[] = visibleAccounts.map((account) => {
      const flow = flowByAccount.get(account.id) ?? { inflow: 0, outflow: 0 };
      return { openingBalance: Number(account.opening_balance), inflow: flow.inflow, outflow: flow.outflow };
    });
    const currency = visibleAccounts[0]?.currency ?? "BRL";

    const titleRows: TitleRow[] = titles.map((title) => ({
      id: title.id,
      direction: title.direction,
      status: title.status,
      amount: Number(title.amount),
      paidAmount: Number(title.paid_amount),
      abatementAmount: Number(title.abatement_amount),
      dueDate: title.due_date,
      partyName: title.party_name,
      createdAt: title.created_at,
      sourceType: title.source_type,
      competencia: title.competencia,
    }));

    const supplyIds = new Set(entries.filter((entry) => entry.cash_out_request?.kind === "supply").map((entry) => entry.id));
    const result = computeFinancialSummary({
      titles: titleRows,
      entries: entries.map((entry) => ({
        id: entry.id,
        reversalOf: entry.reversal_of,
        direction: entry.direction,
        amount: Number(entry.amount),
        competencia: entry.competencia,
        paymentMethod: entry.payment_method,
        drawerSupply: supplyIds.has(entry.id) || (entry.reversal_of !== null && supplyIds.has(entry.reversal_of)),
      })),
      cheques: cheques.map((cheque) => ({
        direction: cheque.direction,
        status: cheque.status,
        amount: Number(cheque.amount),
        titleId: cheque.title_id,
      })),
      accounts: accountRows,
      currency,
      now,
    });
    return cashConsolidated ? result : { ...result, cash: { ...result.cash, consolidated: false } };
  }
}

export class RlsPrismaFinancialSummaryRepository implements FinancialSummaryRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  getSummary(input: FinancialSummaryInput): Promise<FinancialSummary> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const reader = new PrismaFinancialSummaryRepository(tx);
      if (input.userId === undefined) return reader.getSummary(input);
      const actor = { tenantId: input.tenantId, userId: input.userId };
      const scope = await readFinancialScopeInTx(tx, actor);
      const reach = await readAccountReachInTx(tx, actor, scope);
      return reader.getSummary({ ...input, ...financialYardSlice(scope), reach });
    }, { isolationLevel: "RepeatableRead" });
  }
}

export async function createPrismaFinancialSummaryRepository(): Promise<RlsPrismaFinancialSummaryRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialSummaryRepository(prisma);
}
