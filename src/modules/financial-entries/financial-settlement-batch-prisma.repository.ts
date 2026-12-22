import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRlsBudget, type TenantRlsBudget } from "../../database/rls.js";
import { canAccessRequiredYard, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { linkedYardIdsTx, lockOpenCashSessionsTx } from "./financial-entry-prisma.repository.js";
import { accountInactiveError, currencyMismatchError, invalidAccountReferenceError } from "./financial-entry.repository.js";
import type { FinancialSettlementBatchUow, SettlementBatchTransaction } from "./financial-settlement-batch.repository.js";
import { clientActionCollisionError, settlementBatchTimeoutError, type SettlementBatchStatus } from "./financial-settlement-batch.types.js";

// EC-3 — 100 pagamentos medidos em 2,8 a 2,9 s; os 5 s padrão da transação não cobrem a espera por trava.
const SETTLEMENT_BATCH_BUDGET: TenantRlsBudget = { maxWait: 5_000, timeout: 20_000, lockTimeoutMs: 10_000, statementTimeoutMs: 15_000 };

export class PrismaFinancialSettlementBatchUow implements FinancialSettlementBatchUow {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly budget: TenantRlsBudget = SETTLEMENT_BATCH_BUDGET,
  ) {}

  async run<T>(tenantId: string, work: (ctx: SettlementBatchTransaction) => Promise<T>): Promise<T> {
    try {
      return await withTenantRlsBudget(this.prisma, tenantId, this.budget, (tx) =>
        work({ fin: createFinancialUowContextForTx(tx, tenantId, this.prisma), ...this.own(tx) }),
      );
    } catch (error) {
      if (isTimeout(error)) throw settlementBatchTimeoutError();
      throw error;
    }
  }

  private own(tx: Prisma.TransactionClient): Omit<SettlementBatchTransaction, "fin"> {
    return {
      canAccessYard: async (tenantId, userId, yardId) =>
        canAccessRequiredYard(
          await resolveActorAccessScope(
            {
              listByUserForTenant: (candidateUserId, candidateTenantId) =>
                resolveCanonicalUserAccessScopes(tx, candidateUserId, candidateTenantId),
            },
            { tenantId, userId },
          ),
          yardId,
        ),
      findReplay: async (tenantId, actorUserId, clientActionId) => {
        const row = await tx.financialSettlementBatch.findFirst({
          where: { tenant_id: tenantId, actor_user_id: actorUserId, client_action_id: clientActionId },
        });
        if (!row) return undefined;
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
      // Etapa A: só confere. Na etapa B esta leitura vira a reserva com trava que o Financeiro está pondo em create()
      // (ET-3 b), escrita uma vez só; até lá, a conta inativada DURANTE o lote não é vista.
      reserveAccounts: async (tenantId, currency, accountIds) => {
        const accounts = await tx.financialAccount.findMany({
          where: { tenant_id: tenantId, id: { in: [...accountIds] } },
          select: { id: true, is_active: true, currency: true },
        });
        if (accounts.length !== new Set(accountIds).size) throw invalidAccountReferenceError();
        if (accounts.some((account) => !account.is_active)) throw accountInactiveError();
        if (accounts.some((account) => account.currency !== currency)) throw currencyMismatchError();
      },
      createBatch: async (input) => {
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
          // Mesma chave com OUTROS títulos: os dois envios não se encontraram em trava nenhuma, e o índice único decide.
          if (codesOf(error).includes("P2002")) throw clientActionCollisionError();
          throw error;
        }
      },
    };
  }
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
