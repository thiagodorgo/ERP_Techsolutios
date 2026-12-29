import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRlsBudget, type TenantRlsBudget } from "../../database/rls.js";
import { chequeNumberInUseTx } from "../cheques/cheque-prisma.repository.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { NO_FINANCIAL_REACH } from "./financial-yard-scope.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { linkedYardIdsTx, lockOpenCashSessionsTx } from "./financial-entry-prisma.repository.js";
import { accountInactiveError, currencyMismatchError } from "./financial-entry.repository.js";
import type { FinancialSettlementBatchUow, SettlementBatchTransaction } from "./financial-settlement-batch.repository.js";
import { clientActionCollisionError, settlementBatchTimeoutError, type SettlementBatchActor, type SettlementBatchDetails, type SettlementBatchLine, type SettlementBatchStatus } from "./financial-settlement-batch.types.js";

// EC-3 — 100 pagamentos medidos em 2,8 a 2,9 s; os 5 s padrão da transação não cobrem a espera por trava.
const SETTLEMENT_BATCH_BUDGET: TenantRlsBudget = { maxWait: 5_000, timeout: 20_000, lockTimeoutMs: 10_000, statementTimeoutMs: 15_000 };

export class PrismaFinancialSettlementBatchUow implements FinancialSettlementBatchUow {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly budget: TenantRlsBudget = SETTLEMENT_BATCH_BUDGET,
  ) {}

  async run<T>(tenantId: string, work: (ctx: SettlementBatchTransaction) => Promise<T>): Promise<T> {
    try {
      return await withTenantRlsBudget(this.prisma, tenantId, this.budget, (tx) => {
        const fin = createFinancialUowContextForTx(tx, tenantId, this.prisma);
        return work({ fin, ...this.own(tx, fin) });
      });
    } catch (error) {
      if (isTimeout(error)) throw settlementBatchTimeoutError();
      throw error;
    }
  }

  private own(tx: Prisma.TransactionClient, fin: FinancialUowContext): Omit<SettlementBatchTransaction, "fin"> {
    return {
      // B-SEG-FINANCEIRO-PATIO (§4.5-4) — o pátio do lote usa a releitura PRESA da pessoa, não a solta em `tx`:
      // concessão retirada antes é vista aqui (404); retirada depois espera esta escrita.
      canAccessYard: async (tenantId, userId, yardId) => {
        const scope = await fin.lockActorYardScope(userId); // patio no lote
        return canAccessRequiredYard(scope ?? NO_FINANCIAL_REACH, yardId);
      },
      findReplay: async (tenantId, actorUserId, clientActionId) => {
        const row = await tx.financialSettlementBatch.findFirst({
          where: { tenant_id: tenantId, client_action_id: clientActionId },
        });
        if (!row) return undefined;
        if (row.actor_user_id !== actorUserId) throw clientActionCollisionError();
        const where = { tenant_id: tenantId, settlement_batch_id: row.id };
        const entries = await tx.financialEntry.findMany({ where, select: { id: true, title_id: true } });
        const cheques = await tx.cheque.findMany({ where, select: { id: true, title_id: true } });
        return {
          id: row.id,
          yardId: row.yard_id,
          status: row.status as SettlementBatchStatus,
          clientActionId: row.client_action_id,
          occurredAt: row.occurred_at,
          titleIds: [...new Set([...entries, ...cheques].flatMap((item) => (item.title_id ? [item.title_id] : [])))].sort(),
          entryIds: entries.map((item) => item.id).sort(),
          chequeIds: cheques.map((item) => item.id).sort(),
          replayed: true,
          requestFingerprint: row.request_fingerprint,
        };
      },
      linkedYardIds: (tenantId, accountId) => linkedYardIdsTx(tx, tenantId, accountId),
      lockCashSessions: (tenantId, yardId, accountIds, required) => lockOpenCashSessionsTx(tx, tenantId, yardId, accountIds, required),
      // ET-3 b — a mesma reserva com trava do lançamento, com todas as contas do lote de uma vez, em ordem de id.
      reserveAccounts: async (_tenantId, currency, accountIds) => {
        const accounts = await fin.reserveLedgerAccounts(accountIds);
        if (accounts.some((account) => !account.is_active)) throw accountInactiveError();
        if (accounts.some((account) => account.currency !== currency)) throw currencyMismatchError();
      },
      chequeNumberInUse: (tenantId, accountId, number) => chequeNumberInUseTx(tx, tenantId, accountId, number),
      listAccounts: (tenantId, yardId, currency) => tx.financialAccount.findMany({
        where: {
          tenant_id: tenantId,
          currency,
          is_active: true,
          // Mesmo alcance de linkedYardIdsTx: vínculo N:N ou conta de recebimento cadastrada no pátio.
          OR: [
            { yard_links: { some: { tenant_id: tenantId, yard_id: yardId } } },
            { yards: { some: { tenant_id: tenantId, id: yardId } } },
          ],
        },
        select: { id: true, name: true, kind: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      listBatches: async (actor, query) => {
        const { tenantId } = actor;
        const scope = await fin.lockActorYardScope(actor.userId) ?? NO_FINANCIAL_REACH;
        if (query.yardId !== undefined) {
          if (!canAccessRequiredYard(scope, query.yardId)) return undefined;
          const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: query.yardId }, select: { id: true } });
          if (!yard) return undefined;
        }
        const where: Prisma.FinancialSettlementBatchWhereInput = {
          ...batchScope(actor, scope),
          ...(query.yardId === undefined ? {} : { yard_id: query.yardId }),
          direction: query.direction,
          occurred_at: { gte: query.from, lte: query.to },
        };
        const rows = await tx.financialSettlementBatch.findMany({
          where,
          include: batchLines,
          orderBy: [{ occurred_at: "desc" }, { id: "desc" }],
          take: query.limit,
          skip: query.offset,
        });
        const total = await tx.financialSettlementBatch.count({ where });
        return { items: await describeBatches(tx, tenantId, rows), total, limit: query.limit, offset: query.offset };
      },
      getBatch: async (actor, id) => {
        const scope = await fin.lockActorYardScope(actor.userId) ?? NO_FINANCIAL_REACH;
        const row = await tx.financialSettlementBatch.findFirst({ where: { ...batchScope(actor, scope), id }, include: batchLines });
        if (!row) return undefined;
        const [detail] = await describeBatches(tx, actor.tenantId, [row]);
        return detail;
      },
      createBatch: async (input) => {
        // Títulos distintos não compartilham trava e o índice inclui o ator.
        const action = { tenant_id: input.tenantId, client_action_id: input.clientActionId };
        const key = `settlement:${input.tenantId}:${input.clientActionId}`;
        await acquireScopedTransactionLock(tx, key, "exclusive");
        const existing = await tx.financialSettlementBatch.findFirst({ where: action, select: { id: true } });
        if (existing) throw clientActionCollisionError();

        try {
          return await tx.financialSettlementBatch.create({
            data: {
              tenant_id: input.tenantId,
              yard_id: input.yardId,
              actor_user_id: input.actorUserId,
              client_action_id: input.clientActionId,
              request_fingerprint: input.requestFingerprint,
              direction: input.direction,
              currency: input.currency,
              status: input.status,
              occurred_at: input.occurredAt,
            },
            select: { id: true },
          });
        } catch (error) {
          // O índice continua protegendo a chave do mesmo ator.
          if (codesOf(error).includes("P2002")) throw clientActionCollisionError();
          throw error;
        }
      },
    };
  }
}

function batchScope(actor: SettlementBatchActor, scope: EffectiveUserAccessScope): Prisma.FinancialSettlementBatchWhereInput {
  return {
    tenant_id: actor.tenantId,
    ...(scope.organizationWide ? {} : { yard_id: { in: [...scope.yardIds] } }),
  };
}

const batchLines = {
  entries: {
    where: { reversal_of: null },
    orderBy: { id: "asc" },
    select: { id: true, yard_id: true, title_id: true, account_id: true, payment_method: true, amount: true, deleted_at: true },
  },
  cheques: {
    orderBy: { id: "asc" },
    select: { id: true, yard_id: true, title_id: true, account_id: true, amount: true, status: true, cleared_entry_id: true, deleted_at: true },
  },
} satisfies Prisma.FinancialSettlementBatchInclude;

type BatchWithLines = Prisma.FinancialSettlementBatchGetPayload<{ include: typeof batchLines }>;

async function describeBatches(
  tx: Prisma.TransactionClient,
  tenantId: string,
  rows: readonly BatchWithLines[],
): Promise<SettlementBatchDetails[]> {
  const entryIds = rows.flatMap((row) => [
    ...row.entries.filter((entry) => entry.yard_id === row.yard_id).map((entry) => entry.id),
    ...row.cheques.flatMap((cheque) => cheque.yard_id === row.yard_id && cheque.cleared_entry_id ? [cheque.cleared_entry_id] : []),
  ]);
  const reversals = entryIds.length === 0 ? [] : await tx.financialEntry.findMany({
    where: { tenant_id: tenantId, yard_id: { in: [...new Set(rows.map((row) => row.yard_id))] }, reversal_of: { in: entryIds }, deleted_at: null },
    select: { yard_id: true, reversal_of: true },
  });
  const reversed = new Set(reversals.map((row) => [row.yard_id, row.reversal_of].join(":")));
  return rows.map((row) => {
    const chequeEntries = new Set(row.cheques.map((cheque) => cheque.cleared_entry_id));
    const lines: SettlementBatchLine[] = row.entries
      .filter((entry) => entry.yard_id === row.yard_id && !chequeEntries.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        financialTitleId: entry.title_id,
        accountId: entry.account_id,
        paymentMethod: entry.payment_method,
        amount: Number(entry.amount),
        reversed: entry.deleted_at !== null || reversed.has([row.yard_id, entry.id].join(":")),
      }));
    for (const cheque of row.cheques) {
      if (cheque.yard_id !== row.yard_id) continue;
      lines.push({
        id: cheque.id,
        financialTitleId: cheque.title_id,
        accountId: cheque.account_id,
        paymentMethod: "check",
        amount: Number(cheque.amount),
        reversed: cheque.deleted_at !== null || cheque.status === "bounced" || cheque.status === "cancelled" ||
          reversed.has([row.yard_id, cheque.cleared_entry_id].join(":")),
        chequeStatus: cheque.status,
        clearedEntryId: cheque.cleared_entry_id,
      });
    }
    const reversedCount = lines.filter((line) => line.reversed).length;
    return {
      id: row.id,
      yardId: row.yard_id,
      actorUserId: row.actor_user_id,
      occurredAt: row.occurred_at,
      direction: row.direction,
      currency: row.currency,
      total: lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0) / 100,
      status: reversedCount === 0 ? "registered" : reversedCount === lines.length ? "reversed" : "partially_reversed",
      lines,
    };
  });
}
function codesOf(error: unknown): readonly string[] {
  // O comando cru traz o código em `cause`; o tipado, em `meta.driverAdapterError.cause`.
  type Cause = { originalCode?: unknown; code?: unknown };
  const known = error as { code?: unknown; cause?: Cause; meta?: { code?: unknown; driverAdapterError?: { cause?: Cause } } } | null;
  const causes = [known?.cause, known?.meta?.driverAdapterError?.cause];
  return [known?.code, known?.meta?.code, ...causes.flatMap((cause) => [cause?.originalCode, cause?.code])].filter(
    (code): code is string => typeof code === "string",
  );
}

// Transação estourada (Prisma), espera por trava e comando longo (PostgreSQL). Nos três a transação já desfez tudo.
function isTimeout(error: unknown): boolean {
  return codesOf(error).some((code) => ["P2028", "55P03", "57014"].includes(code));
}

export async function createPrismaFinancialSettlementBatchUow(): Promise<PrismaFinancialSettlementBatchUow> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaFinancialSettlementBatchUow(prisma);
}
