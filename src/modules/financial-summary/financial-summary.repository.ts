import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../financial-entries/financial-entry.service.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../financial-titles/financial-title.service.js";
import { getMemoryChequeRepositoryForTests } from "../cheques/cheque.service.js";
import { accountReachFromYards } from "../financial-entries/financial-yard-scope.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { computeFinancialSummary, type AccountBalanceRow } from "./financial-summary.compute.js";
import type { FinancialSummary, FinancialSummaryInput } from "./financial-summary.types.js";

// Varredura completa por tenant (data set pequeno; espelha o InMemory do dashboard operacional).
const FULL_SCAN_LIMIT = Number.MAX_SAFE_INTEGER;

export interface FinancialSummaryRepository {
  getSummary(input: FinancialSummaryInput): Promise<FinancialSummary>;
}

// Read-only: lê os singletons InMemory que os serviços de memória escrevem (título/lançamento/conta/cheque),
// então tudo criado via API aparece aqui. Soma NO BACKEND (P-Ω4-2B-KPI-AGREGADO) — varre TODAS as linhas do
// tenant, não uma página.
export class InMemoryFinancialSummaryRepository implements FinancialSummaryRepository {
  async getSummary(input: FinancialSummaryInput): Promise<FinancialSummary> {
    const { tenantId, now, yardIds } = input;
    const titleRepository = getMemoryFinancialTitleRepositoryForTests();
    const entryRepository = getMemoryFinancialEntryRepositoryForTests();
    const accountRepository = getMemoryFinancialAccountRepositoryForTests();
    const chequeRepository = getMemoryChequeRepositoryForTests();

    const [titlesResult, entriesResult, accountsResult, chequesResult] = await Promise.all([
      titleRepository.list({ tenantId, includeDeleted: false, limit: FULL_SCAN_LIMIT, offset: 0 }),
      entryRepository.list({ tenantId, includeDeleted: false, limit: FULL_SCAN_LIMIT, offset: 0 }),
      accountRepository.list({ tenantId, includeInactive: false, limit: FULL_SCAN_LIMIT, offset: 0 }),
      chequeRepository.list({ tenantId, includeDeleted: false, limit: FULL_SCAN_LIMIT, offset: 0 }),
    ]);

    // B-SEG-FINANCEIRO-PATIO (§4.4-2) — o caixa soma só contas vistas por inteiro (paridade com o Prisma).
    let reach = input.reach;
    if (reach === undefined && yardIds !== undefined) {
      const [links, registered] = await Promise.all([
        accountRepository.linkedYardsByAccount(tenantId, accountsResult.items.map((account) => account.id)),
        getMemoryYardRepositoryForTests().listYards({ tenantId, limit: FULL_SCAN_LIMIT, offset: 0 }),
      ]);
      const linked = [
        ...Array.from(links).flatMap(([accountId, ids]) => ids.map((yardId) => ({ account_id: accountId, yard_id: yardId }))),
        ...registered.items.flatMap((yard) => yard.financialAccountId ? [{ account_id: yard.financialAccountId, yard_id: yard.id }] : []),
      ];
      const stamped = entriesResult.items.map((entry) => ({ account_id: entry.accountId, yard_id: entry.yardId ?? null }));
      reach = accountReachFromYards(linked, stamped, new Set(yardIds));
    }
    const consolidatedIds = reach?.consolidated ?? new Set(accountsResult.items.map((account) => account.id));
    const visibleAccountItems = accountsResult.items.filter((account) => consolidatedIds.has(account.id)); // caixa inteiro
    const cashConsolidated = visibleAccountItems.length === accountsResult.items.length;

    const inScope = (yardId: string | undefined): boolean => yardIds === undefined || (yardId !== undefined && yardIds.includes(yardId));

    // Saldo por conta ATIVA (abertura + Σin − Σout) — reusa sumByAccount do lançamento.
    const accounts: AccountBalanceRow[] = await Promise.all(
      visibleAccountItems.map(async (account) => {
        const { inflow, outflow } = await entryRepository.sumByAccount(tenantId, account.id);
        return { openingBalance: account.openingBalance, inflow, outflow };
      }),
    );
    // currency = a da conta ativa MAIS ANTIGA — paridade com o Prisma (orderBy created_at asc). O list InMemory
    // ordena por created_at DESC, então re-seleciono a mais antiga aqui (latente hoje: v1 trava BRL, mas evita
    // divergência InMemory↔Prisma se multi-moeda for habilitado).
    const oldestAccount = [...visibleAccountItems].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())[0];
    const currency = oldestAccount?.currency ?? "BRL";

    const result = computeFinancialSummary({
      titles: titlesResult.items.filter((t) => inScope(t.yardId)).map((t) => ({
        id: t.id,
        direction: t.direction,
        status: t.status,
        amount: t.amount,
        paidAmount: t.paidAmount,
        abatementAmount: t.abatementAmount,
        dueDate: t.dueDate,
        partyName: t.partyName,
        createdAt: t.createdAt,
        sourceType: t.sourceType,
        competencia: t.competencia,
      })),
      entries: entriesResult.items.filter((e) => inScope(e.yardId)).map((e) => ({ id: e.id, reversalOf: e.reversalOf, direction: e.direction, amount: e.amount, competencia: e.competencia, paymentMethod: e.paymentMethod })),
      // B-SAN3-12a (Emenda E1.F4) — o título vinculado entra na projeção (cheques.linkedPending* do resumo, paridade com o Prisma).
      cheques: chequesResult.items.filter((c) => inScope(c.yardId)).map((c) => ({ direction: c.direction, status: c.status, amount: c.amount, titleId: c.titleId ?? null })),
      accounts,
      currency,
      now,
    });
    return cashConsolidated ? result : { ...result, cash: { ...result.cash, consolidated: false } };
  }
}
