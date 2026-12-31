import type { Prisma, PrismaClient } from "@prisma/client";

import { assertRowsBelongToTenant, withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { PrismaChargeRepository } from "../charging/charge-prisma.repository.js";
import { ChargeService } from "../charging/charge.service.js";
import { centsToMoney, moneyToCents } from "../charging/charge.validators.js";
import type { PartyRoleSnapshot } from "../parties/process-party.types.js";
import { PrismaPayoutAllocationRepository } from "../payouts/payout-allocation-prisma.repository.js";
import { PrismaReleaseRepository } from "../release/release-prisma.repository.js";
import type { TariffResolver } from "../tariffs/tariff-resolution.js";
import type { HeldPaymentQuery, ImpoundExpiryRepository, ImpoundExpiryWriteScope, ImpoundPaymentRepository, IntentWriteScope, YardPaymentAccount } from "./impound-payment.repository.js";
// B-LEG-M03-05 (05b-1-R2, R2.4 item 4) — o livro grava na mesma transação da intenção.
import { ImpoundPaymentLedgerError } from "./impound-payment-ledger.service.js";
import { writeLedgerInTx } from "./impound-payment-ledger.prisma.js";
import {
  ImpoundPaymentError,
  type ImpoundLedgerInputsPort,
  LIVE_LINK_STATUSES,
  type CancelReason,
  type HeldReason,
  type ImpoundPaymentIntent,
  type ImpoundPaymentRef,
  type IntentAccount,
  type IntentStatus,
  type NewIntentInput,
  type PaymentMethod,
  type PaymentProviderSource,
  type PatioOutboxLine,
  type ResolvedImpoundPayment,
} from "./impound-payment.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

const logger = createLogger();
const INTENTS_TABLE = "impound_payment_intents";
const PROCESSES_TABLE = "impound_processes";
const owner = (row: { readonly tenant_id: string }) => ({ tenantId: row.tenant_id });

export function assertDurableLedger(ledgers: PatioOutboxLine["ledgers"]): void {
  if (ledgers.length === 0) {
    throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "channel_disabled", "Online payment is not enabled.");
  }
}

// B-PATIO-REC-01 (v3 §5.2; emenda §10.1 R-ISO) — repositório de baixo nível sobre um executor de TRANSAÇÃO. Só é construído
// dentro do callback de `withTenantRls` (o setter do GUC é a 1ª instrução da transação, `src/database/rls.ts`). Toda
// consulta filtra `tenant_id` EXPLICITAMENTE, além da RLS: no dev e no CI o app conecta como superusuário, que ignora a
// política (PROJECT_MEMORY.md:174-175), e o filtro da aplicação é o que segura (R-ISO item 2).
export class PrismaImpoundPaymentRepository {
  constructor(private readonly client: PrismaExecutor) {}

  // K2 (emenda §12; C2-1 da junta do #488): toda leitura deste repositório passa pelo CANÁRIO, além do filtro `tenant_id`.
  async processExists(tenantId: string, processId: string): Promise<boolean> {
    const rows = await this.client.$queryRaw<Array<{ id: string; tenant_id: string }>>`
      SELECT id, tenant_id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    `;
    assertRowsBelongToTenant(rows.map(owner), tenantId, PROCESSES_TABLE);
    return rows.length > 0;
  }

  // SELECT ... FOR UPDATE do processo — a MESMA trava (e a mesma ordem) do settleProcess e da liberação (v3 §5.3).
  async lockProcess(tenantId: string, processId: string): Promise<{ status: string; yardId?: string } | undefined> {
    const rows = await this.client.$queryRaw<Array<{ status: string; yard_id: string | null; tenant_id: string }>>`
      SELECT status, yard_id, tenant_id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid FOR UPDATE
    `;
    assertRowsBelongToTenant(rows.map(owner), tenantId, PROCESSES_TABLE);
    return rows[0] ? { status: rows[0].status, ...(rows[0].yard_id ? { yardId: rows[0].yard_id } : {}) } : undefined;
  }

  async findById(tenantId: string, intentId: string): Promise<ImpoundPaymentIntent | undefined> {
    const row = await this.client.impoundPaymentIntent.findFirst({ where: { id: intentId, tenant_id: tenantId } });
    const intent = row ? mapIntent(row) : undefined;
    assertRowsBelongToTenant(intent ? [intent] : [], tenantId, INTENTS_TABLE);
    return intent;
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly ImpoundPaymentIntent[]> {
    const rows = await this.client.impoundPaymentIntent.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map(mapIntent);
  }

  async findLiveByProcess(tenantId: string, processId: string): Promise<ImpoundPaymentIntent | undefined> {
    const row = await this.client.impoundPaymentIntent.findFirst({
      where: { tenant_id: tenantId, process_id: processId, status: { in: [...LIVE_LINK_STATUSES] } },
    });
    const live = row ? mapIntent(row) : undefined;
    assertRowsBelongToTenant(live ? [live] : [], tenantId, INTENTS_TABLE);
    return live;
  }

  // B-LEG-M03-05a (fluxo 017) — replay por (organização, ator, chave do cliente). A UNIQUE parcial do banco
  // (`impound_payment_intents_actor_action_client_key`) só amarra linhas com `created_by` e `client_action_id` presentes.
  async findByClientAction(tenantId: string, actorId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined> {
    const row = await this.client.impoundPaymentIntent.findFirst({
      where: { tenant_id: tenantId, created_by: actorId, client_action_id: clientActionId },
    });
    const intent = row ? mapIntent(row) : undefined;
    assertRowsBelongToTenant(intent ? [intent] : [], tenantId, INTENTS_TABLE);
    return intent;
  }

  async insertIntent(input: NewIntentInput): Promise<ImpoundPaymentIntent> {
    try {
      const row = await this.client.impoundPaymentIntent.create({
        data: {
          id: input.id,
          tenant_id: input.tenantId,
          process_id: input.processId,
          status: "pending",
          currency: input.currency,
          amount: centsToMoney(input.amountCents),
          methods: [...input.methods],
          payer_name: input.payerName,
          payer_document: input.payerDocument,
          provider: input.provider,
          ...(input.providerSource && { provider_source: input.providerSource }),
          ...accountColumns(input.account),
          expires_at: input.expiresAt,
          settled_charge_ids: [],
          created_by: input.actorId ?? null,
          public_principal_id: input.publicPrincipalId ?? null,
          updated_by: input.actorId ?? null,
          client_action_id: input.clientActionId ?? null,
          request_digest: input.requestDigest ?? null,
          created_at: input.occurredAt,
          updated_at: input.occurredAt,
        },
      });
      return mapIntent(row);
    } catch (error) {
      // As UNIQUEs parciais são o backstop sob corrida: a do link aberto (`impound_payment_intents_live_link_key`)
      // para a regra (e), e a idempotente (`impound_payment_intents_actor_action_client_key`) para a mesma chave
      // usada em outro processo (a mesma chave no MESMO processo é replay do serviço, sob a trava FOR UPDATE).
      if (isUniqueViolation(error)) {
        if (isClientActionIdUniqueViolation(error)) {
          throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "client_action_id_reused", "This client_action_id was already used for another process.");
        }
        throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "payment_already_pending", "There is already an open payment link for this process.");
      }
      throw translateProviderConnectionWriteError(error, "impound_payment_intents_connection_fkey");
    }
  }

  async insertRef(ref: ImpoundPaymentRef): Promise<void> {
    try {
      await this.client.impoundPaymentRef.create({
        data: {
          intent_id: ref.intentId,
          tenant_id: ref.tenantId,
          provider: ref.provider,
          ...(ref.providerSource && { provider_source: ref.providerSource }),
          ...accountColumns(ref.account),
          external_charge_id: ref.externalChargeId ?? null,
          watch: ref.watch,
          next_check_at: ref.nextCheckAt ?? null,
          watch_until: ref.watchUntil ?? null,
          refund_requested_at: ref.refundRequestedAt ?? null,
        },
      });
    } catch (error) {
      throw translateProviderConnectionWriteError(error, "impound_payment_refs_connection_fkey");
    }
  }
}

// O devido nunca resolve tarifa; se resolvesse, falha fechada (sem tarifa = sem diária). H5 da v3.
const NO_TARIFF: TariffResolver = async () => undefined;

// Wrapper RLS: cada método abre UMA transação da organização (`withTenantRls`). A criação inteira — trava do processo, estado
// do dossiê, devido capado, irmãs, intenção, referência e fila — roda num só `tx` (v3 §5.2, R-KEEP-3).
export class RlsPrismaImpoundPaymentRepository implements ImpoundPaymentRepository, ImpoundExpiryRepository {
  constructor(
    private readonly prismaClient: PrismaClient,
    private readonly ledgerInputs?: (tx: Prisma.TransactionClient) => ImpoundLedgerInputsPort,
  ) {}

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundPaymentRepository(tx).processExists(tenantId, processId));
  }

  listHeldPage({ tenantId, scope, offset, limit }: HeldPaymentQuery) {
    return withTenantRls(this.prismaClient, tenantId, async tx => {
      const where: Prisma.ImpoundPaymentIntentWhereInput = {
        tenant_id: tenantId,
        held_amount: { gt: 0 },
        process: {
          tenant_id: tenantId,
          ...(scope.organizationWide ? {} : {
            OR: [{ yard_id: { in: [...scope.yardIds] } }, { profile_id: { in: [...scope.authorityIds] } }],
          }),
        },
      };
      const [rows, total] = await Promise.all([
        tx.impoundPaymentIntent.findMany({
          where, skip: offset, take: limit, orderBy: [{ created_at: "desc" }, { id: "desc" }],
          include: { process: { select: { vehicle_plate: true } } },
        }),
        tx.impoundPaymentIntent.count({ where }),
      ]);
      assertRowsBelongToTenant(rows.map(owner), tenantId, INTENTS_TABLE);
      return { total, items: rows.map(row => ({ intent: mapIntent(row), plate: row.process.vehicle_plate })) };
    }, { isolationLevel: "RepeatableRead" });
  }

  findById(tenantId: string, intentId: string): Promise<ImpoundPaymentIntent | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundPaymentRepository(tx).findById(tenantId, intentId));
  }

  listByProcess(tenantId: string, processId: string): Promise<readonly ImpoundPaymentIntent[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundPaymentRepository(tx).listByProcess(tenantId, processId));
  }

  findLiveByProcess(tenantId: string, processId: string): Promise<ImpoundPaymentIntent | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundPaymentRepository(tx).findLiveByProcess(tenantId, processId));
  }

  // B-LEG-M03-06a — resolve a referência GLOBAL `patio:<intentId>`, deliberadamente SEM `withTenantRls`: `impound_payment_refs`
  // é a EXCEÇÃO DECLARADA (espelho de `billing_statement_refs`, sem RLS por desenho — ver migration
  // 20260891000000_impound_payment_refs). O filtro acontece aqui por `intent_id = $1::uuid` e o canário `assertRowsBelongToTenant`
  // não se aplica (não há tenantId de entrada para comparar); o retorno é o vínculo dono → intenção, nunca payload externo.
  async resolveImpoundPaymentReference(ref: string): Promise<ResolvedImpoundPayment | null> {
    if (!ref.startsWith("patio:")) return null;
    const intentId = ref.slice("patio:".length);
    const rows = await this.prismaClient.$queryRawUnsafe<Array<{ intent_id: string; tenant_id: string }>>(
      `SELECT intent_id, tenant_id FROM impound_payment_refs WHERE intent_id = $1::uuid`,
      intentId,
    );
    const row = rows[0];
    return row ? { intentId: row.intent_id, tenantId: row.tenant_id } : null;
  }

  findByClientAction(tenantId: string, actorId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundPaymentRepository(tx).findByClientAction(tenantId, actorId, clientActionId));
  }

  listExpiryCandidates(tenantId: string, now: Date, retryBefore: Date, limit: number): Promise<readonly ImpoundPaymentIntent[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.impoundPaymentIntent.findMany({
        where: {
          tenant_id: tenantId,
          OR: [
            { status: "pending", expires_at: { lte: now } },
            { status: "cancel_requested", updated_at: { lte: retryBefore } },
          ],
        },
        orderBy: [{ updated_at: "asc" }, { id: "asc" }],
        take: limit,
      });
      return rows.map(mapIntent);
    });
  }

  withProcessLock<T>(tenantId: string, processId: string, work: (scope: IntentWriteScope) => Promise<T>): Promise<T | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const repository = new PrismaImpoundPaymentRepository(tx);
      const locked = await repository.lockProcess(tenantId, processId);
      if (!locked) return undefined;
      const charges = new ChargeService(new PrismaChargeRepository(tx), NO_TARIFF);
      const releases = new PrismaReleaseRepository(tx);
      return work({
        providerTransaction: tx,
        ledgerInputs: this.ledgerInputs?.(tx),
        findYardAccount: () => findYardAccount(tx, tenantId, locked.yardId),
        findPublicPayer: async () => {
          // O encerramento de um papel existente pode atualizar só o vínculo, sem a trava do processo.
          const [role, ...others] = await tx.$queryRaw<Array<{ id: string; snapshot: PartyRoleSnapshot }>>`
            SELECT id, snapshot FROM process_party_roles
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
              AND role = 'PAYER' AND ended_at IS NULL
            FOR SHARE
          `;
          return role?.snapshot.documentKey && !others.length
            ? { id: role.id, name: role.snapshot.displayName, document: role.snapshot.documentKey } : undefined;
        },
        loadReleaseState: async () => {
          const view = await releases.getActiveReleaseView(tenantId, processId);
          return { processStatus: locked.status, activeReleaseKind: view?.release.kind, yardId: locked.yardId };
        },
        findPublicByAction: async (principalId, clientActionId) => {
          const row = await tx.impoundPaymentIntent.findFirst({ where: {
            tenant_id: tenantId, process_id: processId, public_principal_id: principalId, client_action_id: clientActionId,
          } });
          return row ? mapIntent(row) : undefined;
        },
        readPublicAmounts: async (intentId, method) => {
          if (!locked.yardId) return undefined;
          const ledger = await tx.impoundPaymentLedger.findUnique({
            where: { tenant_id_yard_id_intent_id_operation: {
              tenant_id: tenantId, yard_id: locked.yardId, intent_id: intentId, operation: "charge:" + method,
            } },
            select: {
              service_due_cents: true, platform_margin_cents: true, provider_fee_cents: true,
              amount_cents: true, currency: true,
            },
          });
          return ledger ? {
            yardAmountCents: ledger.service_due_cents,
            platformFeeCents: ledger.platform_margin_cents,
            providerFeeCents: ledger.provider_fee_cents,
            totalPayableCents: ledger.amount_cents,
            currency: ledger.currency,
          } : undefined;
        },
        settleableDue: (projection) => charges.getSettleableDueCents(tenantId, processId, projection?.now, projection?.asOf),
        listByProcess: () => repository.listByProcess(tenantId, processId),
        findByClientAction: (_scopeTenantId, actorId, clientActionId) => repository.findByClientAction(tenantId, actorId, clientActionId),
        insertIntent: (input) => repository.insertIntent(input).catch(refuseUnexpectedWrite),
        insertRef: (ref) => repository.insertRef(ref).catch(refuseUnexpectedWrite),
        expiry: prismaExpiryScope(tx, tenantId, processId),
        releasePayoutReservation: async (intentId, actorId, now) => {
          try {
            await tx.$executeRaw`
              UPDATE payout_charges
              SET status = 'CANCELLED', cancelled_by = ${actorId}::uuid, cancelled_at = ${now},
                  cancel_reason = 'reissue', updated_at = ${now}
              WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
                AND intent_id = ${intentId}::uuid AND status <> 'CANCELLED'
            `;
            await tx.$executeRaw`
              UPDATE payout_allocations SET status = 'CANCELLED'
              WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
                AND intent_id = ${intentId}::uuid AND status IN ('CALCULATED', 'SENT')
            `;
            await tx.$executeRaw`
              UPDATE payout_holds SET status = 'CANCELLED'
              WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
                AND intent_id = ${intentId}::uuid AND status = 'DUE'
            `;
          } catch (error) {
            throw ledgerWriteError(error);
          }
        },
        validateReissue: async (validate) => {
          // Valide os mesmos gatilhos do commit final antes de autorizar o POST externo.
          await tx.$executeRaw`SAVEPOINT impound_reissue_validation`;
          await validate();
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT impound_reissue_validation`;
          await tx.$executeRaw`RELEASE SAVEPOINT impound_reissue_validation`;
        },
        checkReissueConstraints: async () => {
          try {
            await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
          } catch (error) {
            throw ledgerWriteError(error);
          }
        },
        // Sem retrato do livro (2 ou 3 meios, PERGUNTA-DONO-05b-1 aberta; ou sem porta de entradas) não há onde gravar a
        // linha: falha FECHADA com a MESMA recusa de antes, e o `tx` desfaz a intenção e a referência. Com retrato (um meio
        // só, 05b-1-R2), o livro, as partes e a linha de `patio_charge_outbox` nascem neste MESMO `tx` (R2.4 item 4).
        validateEnqueue: assertDurableLedger,
        enqueue: async (line, payout) => {
          assertDurableLedger(line.ledgers);
          assertRowsBelongToTenant(line.ledgers, tenantId, "impound_payment_ledgers");
          try {
            if (payout) {
              if (!locked.yardId) throw new ImpoundPaymentLedgerError(422, "ledger_yard_unset", "The process has no yard.");
              await new PrismaPayoutAllocationRepository().reservePlan(tx, {
                ...payout, tenantId, processId, intentId: line.intentId, yardId: locked.yardId,
              });
            }
            for (const ledger of line.ledgers) await writeLedgerInTx(tx, ledger);
          } catch (error) {
            throw ledgerWriteError(error);
          }
        },
      });
    });
  }
}

function prismaExpiryScope(tx: Prisma.TransactionClient, tenantId: string, processId: string): ImpoundExpiryWriteScope {
  const intentWhere = (id: string) => ({ id, tenant_id: tenantId, process_id: processId });
  const attemptWhere = (intent: ImpoundPaymentIntent) => ({
    ...intentWhere(intent.id),
    status: "cancel_requested",
    updated_at: intent.updatedAt,
    external_charge_id: intent.externalChargeId ?? null,
    paid_amount: 0,
  });

  return {
    findIntent: async (id) => {
      const row = await tx.impoundPaymentIntent.findFirst({ where: intentWhere(id) });
      return row ? mapIntent(row) : undefined;
    },
    closeUnsentCharges: async (id, now) => {
      const direct = await tx.$queryRaw<{ state: string }[]>`
        SELECT o.state FROM vehicle_direct_charge_outbox o
        JOIN vehicle_direct_charge_attempts a ON a.tenant_id = o.tenant_id AND a.id = o.attempt_id
        WHERE o.tenant_id = ${tenantId}::uuid AND a.intent_id = ${id}::uuid
        ORDER BY a.version DESC LIMIT 1 FOR UPDATE OF o
      `;
      if (direct[0]?.state === "ready") {
        await tx.$executeRaw`
          UPDATE vehicle_direct_charge_outbox o
          SET state = 'refused', refusal_code = 'intent_closed_before_dispatch', updated_at = ${now}
          FROM vehicle_direct_charge_attempts a
          WHERE o.tenant_id = ${tenantId}::uuid AND a.tenant_id = o.tenant_id AND a.id = o.attempt_id
            AND a.intent_id = ${id}::uuid AND o.state = 'ready'
        `;
      } else if (direct[0] && direct[0].state !== "refused") {
        // A consulta da cobrança direta pertence à conta conectada histórica.
        return "leased";
      }
      const rows = await tx.$queryRaw<Array<{ status: string; attempts: number }>>`
        SELECT o.status, o.attempts FROM patio_charge_outbox o
        JOIN impound_payment_ledgers l ON l.tenant_id = o.tenant_id AND l.id = o.ledger_id
        WHERE o.tenant_id = ${tenantId}::uuid AND l.intent_id = ${id}::uuid AND o.kind = 'patio_charge_create'
        ORDER BY o.id FOR UPDATE OF o
      `;
      await tx.patioChargeOutbox.updateMany({
        where: { tenant_id: tenantId, kind: "patio_charge_create", status: "PENDING", ledger: { tenant_id: tenantId, intent_id: id } },
        data: { status: "FAILED", lease_until: null, last_error_code: "intent_expired", updated_at: now },
      });
      if (rows.some((row) => row.status === "LEASED")) return "leased";
      return rows.some((row) => row.attempts > 0 || row.status === "DONE") ? "uncertain" : "clear";
    },
    requestCancellation: async (intent, now, actorId) => {
      const row = await tx.impoundPaymentIntent.update({
        where: intentWhere(intent.id),
        data: { status: "cancel_requested", cancel_reason: intent.cancelReason ?? "expire", updated_at: now, updated_by: actorId },
      });
      return mapIntent(row);
    },
    confirmCancellation: async (intent, now) => {
      const changed = await tx.impoundPaymentIntent.updateMany({
        where: attemptWhere(intent),
        data: { status: "cancelled", updated_at: now },
      });
      if (changed.count === 0) return false;
      await tx.impoundPaymentRef.update({
        where: { intent_id: intent.id, tenant_id: tenantId },
        data: { external_charge_id: intent.externalChargeId ?? null, watch: "none", next_check_at: null, watch_until: null },
      });
      return true;
    },
    recordRecoveredCharge: async (intent, chargeId) => {
      const changed = await tx.impoundPaymentIntent.updateMany({
        where: attemptWhere(intent),
        data: { external_charge_id: chargeId, updated_at: intent.updatedAt },
      });
      if (changed.count === 0) return;
      await tx.impoundPaymentRef.update({
        where: { intent_id: intent.id, tenant_id: tenantId },
        data: { external_charge_id: chargeId },
      });
    },
  };
}

// A troca do vínculo e a inativação da conta esperam até a intenção e a fila terminarem de gravar.
async function findYardAccount(
  tx: Prisma.TransactionClient,
  tenantId: string,
  yardId: string | undefined,
): Promise<YardPaymentAccount | undefined> {
  if (!yardId) return undefined;
  const [yard] = await tx.$queryRaw<Array<{ financial_account_id: string | null }>>`
    SELECT financial_account_id FROM yards
    WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid
    FOR SHARE
  `;
  if (!yard?.financial_account_id) return undefined;
  const [account] = await tx.$queryRaw<YardPaymentAccount[]>`
    SELECT currency, is_active AS "isActive", status FROM financial_accounts
    WHERE tenant_id = ${tenantId}::uuid AND id = ${yard.financial_account_id}::uuid
    FOR SHARE
  `;
  return account;
}

// CA-03 (B-GRV-PAGAMENTOS-PLATAFORMA) — falha inesperada ao gravar a intenção ou a referência é do sistema: 500 genérico,
// como no livro e na fila. Crua, a rota responderia 400, como se o pedido estivesse errado. A recusa tipada passa igual.
function refuseUnexpectedWrite(error: unknown): never {
  if (error instanceof ImpoundPaymentError) throw error;
  logger.error({ err: error }, "impound payment intent write failed");
  throw new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
}

// B-LEG-M03-05 (05b-1-R2) — falha ao gravar o livro: a recusa tipada do livro mantém o código; o resto (gatilho, rede, banco)
// vira 500 genérico, sem texto do SQL, e o `tx` desfaz intenção, referência, livro, partes e fila juntos.
function ledgerWriteError(error: unknown): ImpoundPaymentError {
  if (error instanceof ImpoundPaymentLedgerError) {
    return error.statusCode === 409
      ? new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", error.reason, "The ledger operation was replayed with a different payload.")
      : new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", error.reason, "Online payment is not available for this process.");
  }
  return new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
}

export async function createPrismaImpoundPaymentRepository(): Promise<RlsPrismaImpoundPaymentRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaImpoundPaymentRepository(prisma);
}

// ── mapeamento ────────────────────────────────────────────────────────────────────────────────────────────────
function accountColumns(account: IntentAccount): {
  payment_connection_id: string | null;
  payment_group_id: string | null;
  payment_group_connection_id: string | null;
} {
  return account.scope === "group"
    ? { payment_connection_id: null, payment_group_id: account.groupId, payment_group_connection_id: account.groupConnectionId }
    : { payment_connection_id: account.connectionId, payment_group_id: null, payment_group_connection_id: null };
}

type IntentRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly status: string;
  readonly cancel_reason: string | null;
  readonly currency: string;
  readonly amount: Prisma.Decimal;
  readonly paid_amount: Prisma.Decimal;
  readonly applied_amount: Prisma.Decimal;
  readonly held_amount: Prisma.Decimal;
  readonly held_reason: string | null;
  readonly refunded_amount: Prisma.Decimal;
  readonly methods: readonly string[];
  readonly payer_name: string;
  readonly payer_document: string;
  readonly provider: string;
  readonly provider_source: string | null;
  readonly payment_connection_id: string | null;
  readonly payment_group_id: string | null;
  readonly payment_group_connection_id: string | null;
  readonly external_charge_id: string | null;
  readonly pay_url: string | null;
  readonly pix_copy_paste: string | null;
  readonly boleto_line: string | null;
  readonly boleto_url: string | null;
  readonly expires_at: Date;
  readonly settled_charge_ids: readonly string[];
  readonly settled_at: Date | null;
  readonly reversed_at: Date | null;
  readonly created_by: string | null;
  readonly public_principal_id: string | null;
  readonly updated_by: string | null;
  readonly client_action_id: string | null;
  readonly request_digest: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export function mapIntent(row: IntentRecord): ImpoundPaymentIntent {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    status: row.status as IntentStatus,
    cancelReason: (row.cancel_reason ?? undefined) as CancelReason | undefined,
    currency: row.currency,
    amountCents: moneyToCents(row.amount.toFixed(2)),
    paidCents: moneyToCents(row.paid_amount.toFixed(2)),
    appliedCents: moneyToCents(row.applied_amount.toFixed(2)),
    heldCents: moneyToCents(row.held_amount.toFixed(2)),
    heldReason: (row.held_reason ?? undefined) as HeldReason | undefined,
    refundedCents: moneyToCents(row.refunded_amount.toFixed(2)),
    methods: row.methods as PaymentMethod[],
    payerName: row.payer_name,
    payerDocument: row.payer_document,
    provider: row.provider,
    ...(row.provider_source && { providerSource: row.provider_source as PaymentProviderSource }),
    account: mapAccount(row),
    externalChargeId: row.external_charge_id ?? undefined,
    payUrl: row.pay_url ?? undefined,
    pixCopyPaste: row.pix_copy_paste ?? undefined,
    boletoLine: row.boleto_line ?? undefined,
    boletoUrl: row.boleto_url ?? undefined,
    expiresAt: row.expires_at,
    settledChargeIds: [...row.settled_charge_ids],
    settledAt: row.settled_at ?? undefined,
    reversedAt: row.reversed_at ?? undefined,
    createdBy: row.created_by ?? undefined,
    ...(row.public_principal_id ? { publicPrincipalId: row.public_principal_id } : {}),
    updatedBy: row.updated_by ?? undefined,
    clientActionId: row.client_action_id ?? undefined,
    ...(row.request_digest ? { requestDigest: row.request_digest } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// O banco garante "exatamente uma" conta e o par grupo + conexão de grupo (CHECKs da M-REC-1). Linha fora disso é defeito:
// falha fechada, nunca uma conta inventada.
export function mapAccount(row: Pick<IntentRecord, "payment_connection_id" | "payment_group_id" | "payment_group_connection_id">): IntentAccount {
  if (row.payment_group_connection_id && row.payment_group_id && !row.payment_connection_id) {
    return { scope: "group", groupId: row.payment_group_id, groupConnectionId: row.payment_group_connection_id };
  }
  if (row.payment_connection_id && !row.payment_group_connection_id && !row.payment_group_id) {
    return { scope: "organization", connectionId: row.payment_connection_id };
  }
  throw new ImpoundPaymentError(500, "INTERNAL_SERVER_ERROR", "account_inconsistent", "Unexpected error.");
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

function translateProviderConnectionWriteError(error: unknown, constraint: string): unknown {
  if (typeof error !== "object" || error === null) return error;
  const failure = error as {
    code?: unknown;
    meta?: {
      field_name?: unknown;
      driverAdapterError?: { cause?: { constraint?: { index?: unknown }; originalMessage?: string } };
    };
  };
  if (failure.code !== "P2003") return error;

  const fieldName = failure.meta?.field_name;
  const cause = failure.meta?.driverAdapterError?.cause;
  if (fieldName === constraint || fieldName === `${constraint} (index)` ||
      cause?.constraint?.index === constraint || cause?.originalMessage?.includes(`"${constraint}"`)) {
    return new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "provider_changed", "The payment provider changed before creating the payment.");
  }
  return error;
}

// Distingue qual UNIQUE disparou o P2002 pelas colunas do alvo: a idempotente carrega `client_action_id`.
// É lida do campo ESTRUTURADO do driver (nunca da mensagem).
function isClientActionIdUniqueViolation(error: unknown): boolean {
  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) {
    return target.some((column) => column === "client_action_id");
  }
  return typeof target === "string" && target.includes("client_action_id");
}
