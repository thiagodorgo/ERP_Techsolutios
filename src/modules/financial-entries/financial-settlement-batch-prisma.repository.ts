import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRlsBudget, type TenantRlsBudget } from "../../database/rls.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { NO_FINANCIAL_REACH } from "./financial-yard-scope.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { linkedYardIdsTx, lockOpenCashSessionsTx } from "./financial-entry-prisma.repository.js";
import { accountInactiveError, currencyMismatchError } from "./financial-entry.repository.js";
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
      // ET-3 b — a mesma reserva com trava do lançamento, com todas as contas do lote de uma vez, em ordem de id.
      reserveAccounts: async (_tenantId, currency, accountIds) => {
        const accounts = await fin.reserveLedgerAccounts(accountIds);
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
