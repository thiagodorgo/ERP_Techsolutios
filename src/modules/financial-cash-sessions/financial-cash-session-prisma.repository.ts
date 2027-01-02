import { Prisma, type CashOutRequest, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { acquireNamedLockExclusive, acquirePeriodLockShared } from "../../database/financial-period-lock.js";
import { deriveCompetencia } from "../../config/business-time.js";
import { accountInactiveError, currencyMismatchError, periodClosedError } from "../financial-entries/financial-entry.repository.js";
import { reverseEntryInUnit } from "../financial-entries/financial-entry.service.js";
import { reversalDescription } from "../financial-entries/financial-entry.dto.js";
import { runLedgerWrite } from "../financial-entries/ledger-conflict-retry.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { effectiveCashOutLimit, type CashOutLimitTransaction, type CashOutLimitUow } from "./cash-out-limit.js";
import type { CashInRecord, CashOutPaymentTransaction, CashOutPaymentUow, CashOutResult, CashOutReviewRecord } from "./cash-out-payment.service.js";
import { RoleRepository, UserPermissionGrantRepository, UserRoleRepository } from "../core-saas/repositories/index.js";
import { PersistentAuthorizationService } from "../core-saas/services/persistent-authorization.service.js";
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

const cashOutKinds = ["expense", "withdrawal"];

/** O pedido do caixa e o lançamento usam o mesmo callback RLS e o mesmo commit. */
export class PrismaCashOutPaymentUow implements CashOutPaymentUow {
  constructor(private readonly prisma: PrismaClient) {}

  async run<T>(tenantId: string, work: (ctx: CashOutPaymentTransaction) => Promise<T>): Promise<T> {
    const attempt = () => withTenantRls(this.prisma, tenantId, async (tx) => {
      const cash = new PrismaCashSessionRepository(tx).context();
      const fin = createFinancialUowContextForTx(tx, tenantId, this.prisma);
      async function createDrawerEntry(
        tenant: string, session: FinancialCashSession, user: string, requestId: string, now: Date,
        amountCents: number, description: string, direction: "in" | "out",
      ): Promise<string> {
        const period = deriveCompetencia(now);
        await fin.assertPeriodOpenShared(period, periodClosedError);
        const accounts = await fin.reserveLedgerAccounts([session.accountId]);
        if (!accounts[0].is_active) throw accountInactiveError();
        if (accounts[0].currency !== "BRL") throw currencyMismatchError();
        const entry = await fin.entries.create({
          tenantId: tenant, accountId: session.accountId, yardId: session.yardId, cashOutRequestId: requestId,
          reserved: { cashSessionId: session.id, accountsReserved: true }, direction,
          amount: amountCents / 100, currency: "BRL", paymentMethod: "cash", occurredAt: now,
          competencia: period, description, createdBy: user, updatedBy: user,
        });
        return entry.id;
      }

      async function reverseDrawerEntry(
        tenant: string, session: FinancialCashSession, requestId: string, entryId: string,
        user: string, reason: string, now: Date, originalDirection: "in" | "out",
      ): Promise<string> {
        const period = deriveCompetencia(now);
        await fin.assertPeriodOpenShared(period, periodClosedError);
        const entry = await fin.entries.findByIdForUpdate(tenant, entryId);
        if (!entry || entry.cashOutRequestId !== requestId || entry.accountId !== session.accountId ||
            entry.yardId !== session.yardId || entry.direction !== originalDirection || entry.paymentMethod !== "cash" || entry.deletedAt != null) {
          throw new FinancialCashSessionError(409, "cash_out_entry_mismatch", originalDirection === "out" ? "O lançamento não pertence à saída." : "O lançamento não pertence à entrada avulsa.");
        }
        if (entry.cashSessionId !== session.id || session.status !== "open") throw new FinancialCashSessionError(409, "cash_session_closed", "O caixa original não está aberto."); // CASH_OUT_REVERSE_OPEN_SESSION
        await fin.reserveLedgerAccounts([session.accountId]);
        const { counter } = await reverseEntryInUnit(fin, {
          tenantId: tenant, userId: user, entryId, occurredAt: now, competencia: period,
          description: reversalDescription(reason),
          undo: { reason }, reserved: { cashSessionId: session.id, accountsReserved: true },
        });
        return counter.id;
      }

      async function findDrawerRequestForUpdate(tenant: string, requestId: string, kinds: readonly string[]) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM cash_out_requests WHERE tenant_id = ${tenant}::uuid AND id = ${requestId}::uuid
            AND kind IN (${Prisma.join(kinds)}) AND deleted_at IS NULL FOR UPDATE
        `;
        if (rows.length !== 1) return undefined;
        return tx.cashOutRequest.findUnique({ where: { tenant_id_id: { tenant_id: tenant, id: requestId } } });
      }

      const ctx: CashOutPaymentTransaction = {
        lockCashOutLimit: (tenant) => acquireNamedLockExclusive(tx, `cash_out_limit:${tenant}`),
        findOpenForUpdate: cash.findOpenForUpdate,
        // Correção do Financeiro (D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA): espelho do `findOpenForUpdate`
        // para a sessão original FECHADA — mesma trava FOR UPDATE, outra exigência de estado.
        findClosedSessionForUpdate: async (tenant, sessionId) => {
          const rows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM financial_cash_sessions
             WHERE tenant_id = ${tenant}::uuid AND id = ${sessionId}::uuid AND status = 'closed'
             FOR UPDATE
          `;
          if (rows.length !== 1) return undefined;
          const row = await tx.financialCashSession.findUnique({ where: { tenant_id_id: { tenant_id: tenant, id: sessionId } } });
          return row ? map(row) : undefined;
        },
        findSessionWithYard: cash.findSessionWithYard,
        lockActorScope: async (_tenant, user) => { await fin.lockActorYardScope(user); },
        canAccessYard: cash.canAccessYard,
        sumCashMovements: cash.sumCashMovements,
        lockFinancialPeriod: (tenant, period) => acquirePeriodLockShared(tx, tenant, period),
        lockYardForCashOut: async (tenant, yard) => {
          await tx.$queryRaw`SELECT id FROM yards WHERE tenant_id = ${tenant}::uuid AND id = ${yard}::uuid FOR UPDATE`;
        },
        resolveScopeYards: cash.resolveScopeYards,
        findUserNames: cash.findUserNames,
        findYardForPending: async (tenant, yard) => !!(await tx.yard.findFirst({ where: { tenant_id: tenant, id: yard }, select: { id: true } })),
        listPendingCashOuts: async (tenant, yards, limit, offset) => {
          const yardFilter = yards === null ? Prisma.empty : Prisma.sql`AND yard_id = ANY(${uuidList(yards)}::uuid[])`;
          const rows = await tx.$queryRaw<PendingCashOutPageRow[]>`
            WITH pending AS NOT MATERIALIZED (
              SELECT id, cash_session_id, yard_id, status, entry_id, requested_by, requested_at,
                     kind, amount, destination, client_action_id, description, responsible_name, receipt_id
              FROM cash_out_requests
              WHERE tenant_id = ${tenant}::uuid AND status = 'pending' AND deleted_at IS NULL
                ${yardFilter}
            ),
            page AS (
              SELECT * FROM pending
              ORDER BY requested_at ASC, id ASC
              LIMIT ${limit}::int OFFSET ${offset}::int
            ),
            counted AS (
              SELECT COUNT(*) AS total FROM pending
            )
            SELECT page.*, counted.total
            FROM counted LEFT JOIN page ON TRUE
            ORDER BY page.requested_at ASC, page.id ASC
          `;
          return {
            rows: rows.flatMap((row) => row.id === null ? [] : [cashOutReviewRecord(row)]),
            total: Number(rows[0].total),
          };
        },
        findCashOutById: async (tenant, requestId) => {
          const row = await tx.cashOutRequest.findFirst({
            where: { tenant_id: tenant, id: requestId, kind: { in: cashOutKinds }, deleted_at: null },
          });
          return row ? cashOutReviewRecord(row) : undefined;
        },
        findCashOutForUpdate: async (tenant, requestId) => {
          const row = await findDrawerRequestForUpdate(tenant, requestId, cashOutKinds);
          return row ? cashOutReviewRecord(row) : undefined;
        },
        findCashInById: async (tenant, requestId) => {
          const row = await tx.cashOutRequest.findFirst({
            where: { tenant_id: tenant, id: requestId, kind: "supply", deleted_at: null },
          });
          return row ? cashInRecord(row) : undefined;
        },
        findCashInForUpdate: async (tenant, requestId) => {
          const row = await findDrawerRequestForUpdate(tenant, requestId, ["supply"]);
          return row ? cashInRecord(row) : undefined;
        },
        receiptForReview: async (tenant, session, user, receipt, requestId) => {
          const rows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM attachments WHERE tenant_id = ${tenant}::uuid AND id = ${receipt}::uuid
              AND entity_type = 'financial_cash_session' AND entity_id = ${session}::uuid
              AND uploaded_by = ${user}::uuid AND deleted_at IS NULL AND status = 'stored'
              AND purge_requested_at IS NULL FOR UPDATE
          `;
          if (rows.length !== 1) return false;
          return !!(await tx.cashOutRequest.findFirst({ where: { tenant_id: tenant, id: requestId, receipt_id: receipt, deleted_at: null }, select: { id: true } }));
        },
        markCashOutApproved: async (tenant, requestId, entryId, approvedBy, at) => {
          const updated = await tx.cashOutRequest.updateMany({ where: { tenant_id: tenant, id: requestId, status: "pending", deleted_at: null }, data: { status: "paid", entry_id: entryId, approved_by: approvedBy, approved_at: at } });
          if (updated.count !== 1) throw new Error("cash-out approval status changed");
          return cashOutResult(await tx.cashOutRequest.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenant, id: requestId } } }));
        },
        markCashOutRejected: async (tenant, requestId, rejectedBy, reason, at) => {
          const updated = await tx.cashOutRequest.updateMany({ where: { tenant_id: tenant, id: requestId, status: "pending", deleted_at: null }, data: { status: "rejected", approved_by: rejectedBy, approved_at: at, reject_reason: reason } });
          if (updated.count !== 1) throw new Error("cash-out rejection status changed");
          return cashOutResult(await tx.cashOutRequest.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenant, id: requestId } } }));
        },
        findCashOutByClientAction: async (tenant, action) => {
          const row = await tx.cashOutRequest.findFirst({ where: { tenant_id: tenant, client_action_id: action, deleted_at: null } });
          return row ? { ...cashOutResult(row), kind: row.kind } : undefined;
        },
        receiptAvailable: async (tenant, session, user, receipt) => {
          const attachments = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM attachments WHERE tenant_id = ${tenant}::uuid AND id = ${receipt}::uuid
              AND entity_type = 'financial_cash_session' AND entity_id = ${session}::uuid
              AND uploaded_by = ${user}::uuid AND deleted_at IS NULL AND status = 'stored'
              AND purge_requested_at IS NULL FOR UPDATE
          `;
          if (attachments.length !== 1) return false;
          return !(await tx.cashOutRequest.findFirst({ where: { tenant_id: tenant, receipt_id: receipt }, select: { id: true } }));
        },
        getCashOutLimit: async (tenant) => {
          const row = await tx.tenantSetting.findUnique({ where: { tenant_id_key: { tenant_id: tenant, key: "cash_out_limit_cents" } } });
          return effectiveCashOutLimit(row?.value);
        },
        sumCashOutsByDestinationDay: async (tenant, yard, destination, start, end) => {
          const rows = await tx.$queryRaw<Array<{ cents: bigint }>>`
            SELECT COALESCE(SUM(amount) * 100, 0)::bigint AS cents FROM cash_out_requests
             WHERE tenant_id = ${tenant}::uuid AND yard_id = ${yard}::uuid
               AND kind IN ('expense', 'withdrawal') AND deleted_at IS NULL
               AND ((status = 'pending' AND requested_at >= ${start} AND requested_at < ${end})
                 OR (status = 'paid' AND COALESCE(approved_at, requested_at) >= ${start}
                     AND COALESCE(approved_at, requested_at) < ${end}))
          `;
          return rows[0]?.cents ?? 0n;
        },
        createCashOut: async (tenant, session, user, input, status, requestedAt) => {
          const row = await tx.cashOutRequest.create({ data: {
            tenant_id: tenant, yard_id: session.yardId, cash_session_id: session.id,
            kind: input.kind, amount: (input.amountCents / 100).toFixed(2), destination: input.destination,
            responsible_name: input.responsibleName ?? null, description: input.description ?? null,
            status, requested_at: requestedAt, requested_by: user, client_action_id: input.clientActionId, receipt_id: input.receipt ?? null,
          } });
          return cashOutResult(row);
        },
        createCashIn: async (tenant, session, user, input, requestedAt) => {
          const row = await tx.cashOutRequest.create({ data: {
            tenant_id: tenant, yard_id: session.yardId, cash_session_id: session.id,
            kind: "supply", amount: (input.amountCents / 100).toFixed(2), destination: input.reason,
            responsible_name: input.broughtBy, status: "registered", requested_at: requestedAt,
            requested_by: user, client_action_id: input.clientActionId,
          } });
          return cashOutResult(row);
        },
        createCashOutEntry: (tenant, session, user, input, requestId, now) =>
          createDrawerEntry(tenant, session, user, requestId, now, input.amountCents, input.description ?? input.destination, "out"),
        createCashInEntry: (tenant, session, user, input, requestId, now) =>
          createDrawerEntry(tenant, session, user, requestId, now, input.amountCents, `Entrada avulsa no caixa: ${input.reason}`, "in"),
        reverseCashOutEntry: (tenant, session, requestId, entryId, user, reason, now) =>
          reverseDrawerEntry(tenant, session, requestId, entryId, user, reason, now, "out"),
        reverseCashInEntry: (tenant, session, requestId, entryId, user, reason, now) =>
          reverseDrawerEntry(tenant, session, requestId, entryId, user, reason, now, "in"),
        /**
         * Correção do Financeiro sobre gaveta JÁ FECHADA: as mesmas conferências do estorno de balcão
         * (pedido × lançamento × sessão, sob FOR UPDATE), mas a sessão original tem de estar FECHADA e o
         * contra-lançamento nasce SEM sessão (`withoutCashSession: true`, opção existente do
         * `reverseEntryInUnit`) — o fechamento e seus totais congelados não são tocados, e o valor cai no
         * dia do acerto, com o ator autenticado e o motivo gravados no lançamento inverso.
         */
        reverseClosedCashOutEntry: async (tenant, session, requestId, entryId, user, reason, now) => {
          const period = deriveCompetencia(now);
          await fin.assertPeriodOpenShared(period, periodClosedError);
          const entry = await fin.entries.findByIdForUpdate(tenant, entryId);
          if (!entry || entry.cashOutRequestId !== requestId || entry.accountId !== session.accountId ||
              entry.yardId !== session.yardId || entry.cashSessionId !== session.id ||
              entry.direction !== "out" || entry.paymentMethod !== "cash" || entry.deletedAt != null) {
            throw new FinancialCashSessionError(409, "cash_out_entry_mismatch", "O lançamento não pertence à saída.");
          }
          if (session.status !== "closed") throw new FinancialCashSessionError(409, "cash_session_open", "O caixa original não está fechado."); // CASH_OUT_CORRECTION_CLOSED_SESSION
          const { counter } = await reverseEntryInUnit(fin, {
            tenantId: tenant, userId: user, entryId, occurredAt: now, competencia: period,
            description: reversalDescription(reason),
            undo: { reason }, withoutCashSession: true,
          });
          return counter.id;
        },
        markCashOutReversed: async (tenant, requestId, entryId) => {
          const updated = await tx.cashOutRequest.updateMany({
            where: { tenant_id: tenant, id: requestId, entry_id: entryId, status: "paid", deleted_at: null },
            data: { status: "cancelled" },
          });
          if (updated.count !== 1) throw new FinancialCashSessionError(409, "already_reversed", "Saída já alterada.");
          return cashOutResult(await tx.cashOutRequest.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenant, id: requestId } } }));
        },
        markCashOutPaid: async (tenant, requestId, entryId) => {
          const updated = await tx.cashOutRequest.updateMany({ where: { tenant_id: tenant, id: requestId, status: "registered", deleted_at: null }, data: { status: "paid", entry_id: entryId } });
          if (updated.count !== 1) throw new Error("cash-out status changed during payment");
          const row = await tx.cashOutRequest.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenant, id: requestId } } });
          return cashOutResult(row);
        },
      };
      return work(ctx);
    });
    // A saída trava caixa → pátio; a quitação trava pátio → caixa. O conflito que o banco desfaz se repete, como nas outras portas.
    try { return await runLedgerWrite(attempt); }
    catch (error) {
      // Outra sessão pode ter reivindicado a mesma ação; a primeira transação já foi revertida.
      if ((error as { code?: unknown } | null)?.code === "P2002") return runLedgerWrite(attempt);
      throw error;
    }
  }
}

/** Configuração por organização; escrita serializa com pagamentos em andamento. */
export class PrismaCashOutLimitUow implements CashOutLimitUow {
  constructor(private readonly prisma: PrismaClient) {}
  run<T>(tenantId: string, work: (ctx: CashOutLimitTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, async (tx) => work({
      lockLimit: (tenant) => acquireNamedLockExclusive(tx, `cash_out_limit:${tenant}`),
      readLimit: async (tenant) => (await tx.tenantSetting.findUnique({ where: { tenant_id_key: { tenant_id: tenant, key: "cash_out_limit_cents" } } }))?.value,
      writeLimit: async (tenant, user, value) => {
        await tx.tenantSetting.upsert({
          where: { tenant_id_key: { tenant_id: tenant, key: "cash_out_limit_cents" } },
          create: { tenant_id: tenant, key: "cash_out_limit_cents", value: String(value), category: "cash", updated_by: user },
          update: { value: String(value), category: "cash", updated_by: user },
        });
      },
    }));
  }
}

type CashOutReviewRow = Pick<CashOutRequest,
  "id" | "cash_session_id" | "yard_id" | "status" | "entry_id" | "requested_by" | "requested_at" |
  "kind" | "amount" | "destination" | "client_action_id" | "description" | "responsible_name" | "receipt_id"
>;
type PendingCashOutPageRow = { total: bigint } & (CashOutReviewRow | { id: null });

function cashOutReviewRecord(row: CashOutReviewRow): CashOutReviewRecord {
  if ((row.kind !== "expense" && row.kind !== "withdrawal") || !row.client_action_id) throw new Error("invalid persisted cash-out request");
  return {
    ...cashOutResult(row), cashSessionId: row.cash_session_id, yardId: row.yard_id,
    requestedBy: row.requested_by, requestedAt: row.requested_at,
    input: {
      kind: row.kind, amountCents: row.amount.mul(100).toNumber(), destination: row.destination,
      clientActionId: row.client_action_id,
      ...(row.description ? { description: row.description } : {}),
      ...(row.responsible_name ? { responsibleName: row.responsible_name } : {}),
      ...(row.receipt_id ? { receipt: row.receipt_id } : {}),
    },
  };
}

function cashInRecord(row: CashOutRequest): CashInRecord {
  return { ...cashOutResult(row), cashSessionId: row.cash_session_id, yardId: row.yard_id, requestedBy: row.requested_by };
}

function cashOutResult(row: { id: string; status: string; entry_id: string | null; requested_by: string; cash_session_id: string }): CashOutResult {
  return { id: row.id, status: row.status, ...(row.entry_id ? { entryId: row.entry_id } : {}), requestedBy: row.requested_by, cashSessionId: row.cash_session_id };
}

/**
 * As leituras e escritas do caixa. Nasce só dentro do `withTenantRls` de `run`, já ligada à transação que fixou a
 * organização: é isso que a guarda dos acessos prova, e por isso não é uma função que recebe a transação de quem chama.
 */
class PrismaCashSessionRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  context(): CashSessionTransaction {
    return {
      resolveCashPermissions: async (tenantId, userId) => {
        const authorization = new PersistentAuthorizationService(
          new UserRoleRepository(this.tx),
          new RoleRepository(this.tx),
          {
            findStatusForTenant: async (id, tenant) => {
              const user = await this.tx.user.findFirst({
                where: { tenant_id: tenant, id },
                select: { status: true, local_auth_credentials: { select: { must_change_password: true } } },
              });
              return user ? {
                status: user.status,
                mustChangePassword: user.local_auth_credentials.some((credential) => credential.must_change_password),
              } : null;
            },
          },
          new UserPermissionGrantRepository(this.tx),
        );
        const effective = await authorization.resolveForActor({ tenantId, userId });
        return effective.roles.length ? effective.permissions : [];
      },
      findForReview: async (tenantId, cashSessionId) => {
        const [row] = await this.tx.$queryRaw<Array<{
          yard_id: string;
          status: FinancialCashSession["status"];
          difference_cents: bigint | null;
          closed_by: string | null;
          difference_reviewed_at: Date | null;
        }>>`
          SELECT yard_id, status, round(difference_amount * 100)::bigint AS difference_cents,
                 closed_by, difference_reviewed_at
            FROM financial_cash_sessions
           WHERE tenant_id = ${tenantId}::uuid AND id = ${cashSessionId}::uuid
           FOR UPDATE
        `;
        if (!row) return undefined;
        return {
          session: {
            yardId: row.yard_id,
            status: row.status,
            differenceAmountCents: row.difference_cents ?? undefined,
            closedBy: row.closed_by ?? undefined,
          },
          reviewedAt: row.difference_reviewed_at,
        };
      },
      saveReview: async (tenantId, cashSessionId, yardId, userId, note) => {
        const [saved] = await this.tx.$queryRaw<Array<{ difference_reviewed_at: Date }>>`
          UPDATE financial_cash_sessions
             SET difference_reviewed_by = ${userId}::uuid,
                 difference_reviewed_at = clock_timestamp(),
                 difference_review_note = ${note}
           WHERE tenant_id = ${tenantId}::uuid AND id = ${cashSessionId}::uuid AND yard_id = ${yardId}::uuid
             AND difference_reviewed_at IS NULL -- REVIEW_ONCE
          RETURNING difference_reviewed_at
        `;
        if (!saved) return undefined;
        await this.tx.auditLog.create({
          data: {
            tenant_id: tenantId,
            actor_user_id: userId,
            action: "financial_cash_session.difference_reviewed",
            entity: "financial_cash_session",
            entity_id: cashSessionId,
            metadata: { yard_id: yardId },
          },
        });
        return saved.difference_reviewed_at;
      },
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
                 cor.id::text AS cash_out_request_id, cor.kind AS cash_out_kind, cor.destination,
                 cor.requested_by::text AS requested_by, cor.receipt_id::text AS cash_out_receipt_id,
                 ${CASH_OUT_DISPLAY_COLUMNS},
                 ${CASH_IN_DISPLAY_COLUMNS},
                 CASE
                   WHEN e.direction = 'out' AND e.reversal_of IS NULL THEN 'other_out'
                   WHEN ${IS_SETTLEMENT} THEN 'settlement'
                   ELSE 'other'
                 END AS origin
            ${CASH_ENTRIES}
            LEFT JOIN cash_out_requests cor ON cor.tenant_id = e.tenant_id AND cor.id = e.cash_out_request_id AND cor.entry_id = e.id AND cor.deleted_at IS NULL AND cor.kind IN ('expense', 'withdrawal')
            ${CASH_DISPLAY_JOINS}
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
          ...cashRequestDisplay(row),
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
      sumDayByPerson: async (tenantId, yardIds, start, end) => {
        if (yardIds !== null && yardIds.length === 0) return [];
        const rows = await this.tx.$queryRaw<Array<{ user_id: string; method: string; received_cents: bigint }>>`
          SELECT COALESCE(e.created_by::text, '') AS user_id, e.payment_method AS method,
                 round(sum(CASE WHEN e.direction = 'out' THEN -e.amount ELSE e.amount END) * 100)::bigint AS received_cents
            ${movementRows(tenantId, yardIds, start, end)}
             AND (ims.id IS NOT NULL OR sr.id IS NOT NULL)
           GROUP BY e.created_by, e.payment_method
           ORDER BY e.created_by, e.payment_method
        `;
        return rows.map((row) => ({ userId: row.user_id, method: row.method, receivedCents: row.received_cents }));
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
                 cor.id::text AS cash_out_request_id, cor.kind AS cash_out_kind, cor.destination,
                 cor.requested_by::text AS requested_by, cor.receipt_id::text AS cash_out_receipt_id,
                 ${CASH_OUT_DISPLAY_COLUMNS},
                 ${CASH_IN_DISPLAY_COLUMNS},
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
            ${movementRows(tenantId, yardIds, start, end, CASH_DISPLAY_JOINS)}
            ${methodFilter}
            ${searchFilter}
           ORDER BY e.created_at DESC, e.id DESC
           LIMIT ${limit} OFFSET ${offset}
        `;
        const total = await this.countDayRows(tenantId, yardIds, start, end, methodFilter, searchFilter);
        return { rows: rows.map(mapMovementRow), total };
      },
      findOwnCashOutRequests: async (tenantId, requestedBy, yardIds, start, end) => {
        if (yardIds !== null && yardIds.length === 0) return [];
        const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND r.yard_id = ANY(${uuidList(yardIds)}::uuid[])`;
        const rows = await this.tx.$queryRaw<Array<OwnCashOutSqlRow>>`
          SELECT r.id::text AS id, r.yard_id::text AS yard_id, r.kind, round(r.amount * 100)::bigint AS amount_cents,
                 r.destination, r.description, r.status, r.requested_at, r.reject_reason
            FROM cash_out_requests r
            LEFT JOIN financial_cash_sessions cs ON cs.tenant_id = r.tenant_id AND cs.id = r.cash_session_id
           WHERE r.tenant_id = ${tenantId}::uuid AND r.requested_by = ${requestedBy}::uuid -- OWN_REQUESTS_ONLY
             ${yardFilter}
             AND r.kind IN ('expense', 'withdrawal') AND r.deleted_at IS NULL AND r.requested_at < ${end}
             AND ((r.status = 'pending' AND (r.requested_at >= ${start} OR cs.status = 'open'))
               OR (r.status = 'rejected' AND COALESCE(r.approved_at, r.requested_at) >= ${start}
                   AND COALESCE(r.approved_at, r.requested_at) < ${end}))
           ORDER BY r.requested_at DESC, r.id DESC
           LIMIT 50
        `;
        return rows.map((row) => ({
          id: row.id, yardId: row.yard_id, kind: row.kind, amountCents: row.amount_cents, destination: row.destination,
          description: row.description, status: row.status, requestedAt: row.requested_at, rejectReason: row.reject_reason,
        }));
      },
      findClosedSessions: async (tenantId, yardIds, filter, limit, offset) => {
        if (yardIds !== null && yardIds.length === 0) return { rows: [], total: 0 };
        const from = filter.from ?? new Date(0);
        const to = filter.to ?? new Date(8640000000000000);
        const yardFilter = filter.yardId === undefined ? Prisma.empty : Prisma.sql`AND cs.yard_id = ${filter.yardId}::uuid`;
        const personFilter =
          filter.personId === undefined ? Prisma.empty : Prisma.sql`AND (cs.opened_by = ${filter.personId}::uuid OR cs.closed_by = ${filter.personId}::uuid)`;
        const reviewFilter =
          filter.onlyToReview === true
            ? Prisma.sql`AND cs.difference_amount <> 0 AND cs.difference_reviewed_at IS NULL`
            : Prisma.empty;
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
                 cs.difference_reviewed_by::text AS difference_reviewed_by,
                 cs.difference_reviewed_at,
                 cs.difference_review_note,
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
            review: row.difference_reviewed_at === null ? null : {
              by: row.difference_reviewed_by,
              at: row.difference_reviewed_at,
              note: row.difference_review_note,
            },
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
             AND cs.difference_reviewed_at IS NULL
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

type CashOutDisplaySqlRow = {
  cash_out_request_id: string | null; cash_out_kind: string | null; destination: string | null;
  requested_by: string | null; cash_out_receipt_id: string | null;
  cash_out_description: string | null; cash_out_responsible: string | null;
  cash_out_approved_by: string | null; cash_out_reversed: boolean;
  reversed_out_kind: string | null; reversed_out_destination: string | null; reversed_out_description: string | null;
  cash_in_id: string | null;
  cash_in_reason: string | null;
  cash_in_brought_by: string | null;
  cash_in_requested_by: string | null;
  cash_in_reversed: boolean;
  cash_in_reversal: boolean;
  cash_in_open: boolean;
  cash_in_reconciled: boolean;
};

type CounterReceiptSqlRow = CashOutDisplaySqlRow & {
  id: string;
  amount_cents: bigint;
  occurred_at: Date;
  created_by: string;
  origin: string;
};

type OwnCashOutSqlRow = {
  id: string; yard_id: string; kind: string; amount_cents: bigint; destination: string; description: string | null;
  status: "pending" | "rejected"; requested_at: Date; reject_reason: string | null;
};

type MovementSqlRow = CashOutDisplaySqlRow & {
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
} & (
  | { difference_reviewed_at: null; difference_reviewed_by: null; difference_review_note: null }
  | { difference_reviewed_at: Date; difference_reviewed_by: string; difference_review_note: string }
);

function cashRequestDisplay(row: CashOutDisplaySqlRow) {
  const reversalOf = row.reversed_out_kind == null || row.reversed_out_destination == null ? {} : {
    cashOutReversalOf: { kind: row.reversed_out_kind, destination: row.reversed_out_destination, description: row.reversed_out_description },
  };
  const cashOut = row.cash_out_request_id == null ? reversalOf : {
    cashOutRequestId: row.cash_out_request_id, cashOutKind: row.cash_out_kind ?? undefined,
    destination: row.destination ?? undefined, requestedBy: row.requested_by ?? undefined,
    cashOutReceiptId: row.cash_out_receipt_id ?? undefined,
    cashOutDescription: row.cash_out_description ?? undefined, cashOutResponsible: row.cash_out_responsible ?? undefined,
    cashOutApprovedBy: row.cash_out_approved_by ?? undefined, cashOutReversed: row.cash_out_reversed,
  };
  if (row.cash_in_id == null || row.cash_in_reason == null || row.cash_in_brought_by == null || row.cash_in_requested_by == null) return cashOut;
  return {
    ...cashOut,
    cashIn: {
      id: row.cash_in_id, reason: row.cash_in_reason, broughtBy: row.cash_in_brought_by,
      requestedBy: row.cash_in_requested_by, reversed: row.cash_in_reversed, reversal: row.cash_in_reversal,
      open: row.cash_in_open, reconciled: row.cash_in_reconciled,
    },
  };
}

function mapMovementRow(row: MovementSqlRow): YardCashMovementRow {
  return {
    id: row.id,
    at: row.at,
    yardId: row.yard_id,
    method: row.method,
    amountCents: row.amount_cents,
    createdBy: row.created_by,
    ...cashRequestDisplay(row),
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

const CASH_OUT_DISPLAY_COLUMNS = Prisma.sql`
  cor.description AS cash_out_description, cor.responsible_name AS cash_out_responsible,
  cor.approved_by::text AS cash_out_approved_by, COALESCE(cor.status = 'cancelled', false) AS cash_out_reversed,
  cout.kind AS reversed_out_kind, cout.destination AS reversed_out_destination, cout.description AS reversed_out_description
`;

const CASH_IN_DISPLAY_COLUMNS = Prisma.sql`
  cin.id::text AS cash_in_id, cin.destination AS cash_in_reason, cin.responsible_name AS cash_in_brought_by,
  cin.requested_by::text AS cash_in_requested_by, COALESCE(cin.status = 'cancelled', false) AS cash_in_reversed,
  (e.reversal_of IS NOT NULL) AS cash_in_reversal, COALESCE(cin_session.status = 'open', false) AS cash_in_open,
  COALESCE(cin_original.reconciled, e.reconciled) AS cash_in_reconciled
`;

/** Só para exibir: cada junção casa por chave única, então não multiplica a linha. As somas do dia não passam por aqui. */
const CASH_DISPLAY_JOINS = Prisma.sql`
  LEFT JOIN financial_entries cin_original ON cin_original.tenant_id = e.tenant_id AND cin_original.id = e.reversal_of
    AND cin_original.cash_session_id = e.cash_session_id AND cin_original.deleted_at IS NULL
  LEFT JOIN cash_out_requests cin ON cin.tenant_id = e.tenant_id
    AND cin.id = COALESCE(e.cash_out_request_id, cin_original.cash_out_request_id)
    AND cin.entry_id = COALESCE(cin_original.id, e.id) AND cin.cash_session_id = e.cash_session_id
    AND cin.kind = 'supply' AND cin.deleted_at IS NULL
  LEFT JOIN financial_cash_sessions cin_session ON cin_session.tenant_id = cin.tenant_id AND cin_session.id = cin.cash_session_id
  LEFT JOIN cash_out_requests cout ON cout.tenant_id = e.tenant_id AND cout.id = cin_original.cash_out_request_id
    AND cout.entry_id = cin_original.id AND cout.kind IN ('expense', 'withdrawal') AND cout.deleted_at IS NULL
`;

/** B-PAGINA-DO-CAIXA F1 — o FROM comum do movimento do dia: quitações (ims), estornos (sr) e o resto em dinheiro. */
function movementRows(tenantId: string, yardIds: readonly string[] | null, start: Date, end: Date, displayJoins = Prisma.empty): Prisma.Sql {
  const yardFilter = yardIds === null ? Prisma.empty : Prisma.sql`AND e.yard_id = ANY(${uuidList(yardIds)}::uuid[]) -- MOVEMENTS_YARD_FILTER`;
  return Prisma.sql`
            FROM financial_entries e
            LEFT JOIN impound_manual_settlements ims ON ims.tenant_id = e.tenant_id AND ims.entry_id = e.id
            LEFT JOIN impound_settlement_reversals sr ON sr.tenant_id = e.tenant_id AND sr.counter_entry_id = e.id
            LEFT JOIN impound_processes p ON p.tenant_id = e.tenant_id AND p.id = COALESCE(ims.process_id, sr.process_id)
            LEFT JOIN cash_out_requests cor ON cor.tenant_id = e.tenant_id AND cor.id = e.cash_out_request_id AND cor.entry_id = e.id AND cor.deleted_at IS NULL AND cor.kind IN ('expense', 'withdrawal')
            ${displayJoins}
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

