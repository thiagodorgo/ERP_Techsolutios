import { randomUUID } from "node:crypto";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { FinancialAccount } from "../financial-accounts/financial-account.types.js";
import { withMemoryYardLock } from "../yard/yard.repository.js";

import {
  ImpoundPaymentError,
  LIVE_INTENT_STATUSES,
  LIVE_LINK_STATUSES,
  type ImpoundLedgerInputsPort,
  type ImpoundPaymentIntent,
  type ImpoundPaymentRef,
  type ImpoundPayoutReservation,
  type NewIntentInput,
  type PatioOutboxLine,
  type ProcessReleaseState,
  type PublicPaymentPayer,
  type ResolvedImpoundPayment,
  type DueProjection,
  type SettleableDue,
} from "./impound-payment.types.js";
import { isExpiryDue } from "./impound-payment.expiry.js";
import type { PatioChargeOutboxStatus } from "./patio-charge.repository.js";

// B-PATIO-REC-01 (v3 §5.2, emenda §10.1 R-ISO) — a porta de persistência da intenção.
// R-ISO: TODA consulta recebe `tenantId` e filtra por ele explicitamente (além da RLS no Prisma); a busca por id de outra
// organização devolve `undefined` (→ 404), nunca a linha. O canário `assertRowsBelongToTenant` mora no serviço.

// O que se faz SOB a trava do processo (FOR UPDATE do processo no Prisma; fila por processo na memória). Tudo no mesmo
// `tx`: a leitura do estado do processo, o devido capado, as irmãs, e as gravações da intenção, da referência e da fila.
export type YardPaymentAccount = Pick<FinancialAccount, "currency" | "isActive" | "status">;

export type FrozenPublicPaymentAmounts = {
  yardAmountCents: number;
  platformFeeCents: number;
  providerFeeCents: number;
  totalPayableCents: number;
  currency: string;
};

export interface IntentWriteScope {
  readonly ledgerInputs?: ImpoundLedgerInputsPort;
  readPublicAmounts?(intentId: string, method: string): Promise<FrozenPublicPaymentAmounts | undefined>;
  findPublicPayer?(): Promise<PublicPaymentPayer | undefined>;
  findPublicByAction?(principalId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined>;
  readonly providerTransaction?: import("@prisma/client").Prisma.TransactionClient;
  findYardAccount(): Promise<YardPaymentAccount | undefined>;
  loadReleaseState(): Promise<ProcessReleaseState | undefined>;
  settleableDue(projection?: DueProjection): Promise<SettleableDue | undefined>;
  listByProcess(): Promise<readonly ImpoundPaymentIntent[]>;
  // B-LEG-M03-05a (fluxo 017) — replay por (organização, ator, chave do cliente). `undefined` = chave ainda não usada.
  findByClientAction(tenantId: string, actorId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined>;
  insertIntent(input: NewIntentInput): Promise<ImpoundPaymentIntent>;
  insertRef(ref: ImpoundPaymentRef): Promise<void>;
  validateEnqueue?(ledgers: PatioOutboxLine["ledgers"]): void;
  enqueue(line: PatioOutboxLine, payout?: ImpoundPayoutReservation): Promise<void>;
  releasePayoutReservation?(intentId: string, actorId: string, now: Date): Promise<void>;
  checkReissueConstraints?(): Promise<void>;
  validateReissue?(work: () => Promise<void>): Promise<void>;
  readonly expiry?: ImpoundExpiryWriteScope;
}

export interface ImpoundExpiryWriteScope {
  findIntent(intentId: string): Promise<ImpoundPaymentIntent | undefined>;
  closeUnsentCharges(intentId: string, now: Date): Promise<"clear" | "leased" | "uncertain">;
  requestCancellation(intent: ImpoundPaymentIntent, now: Date, actorId?: string): Promise<ImpoundPaymentIntent>;
  confirmCancellation(intent: ImpoundPaymentIntent, now: Date): Promise<boolean>;
  recordRecoveredCharge(intent: ImpoundPaymentIntent, chargeId: string): Promise<void>;
}

export interface ImpoundExpiryRepository extends Pick<ImpoundPaymentRepository, "withProcessLock"> {
  listExpiryCandidates(tenantId: string, now: Date, retryBefore: Date, limit: number): Promise<readonly ImpoundPaymentIntent[]>;
}

export type HeldPaymentRow = { intent: ImpoundPaymentIntent; plate: string | null };
export type HeldPaymentPage = { items: readonly HeldPaymentRow[]; total: number };
export type HeldPaymentQuery = {
  tenantId: string;
  scope: EffectiveUserAccessScope;
  offset: number;
  limit: number;
  readProcess: (processId: string) => Promise<{ plate: string | null } | undefined>;
};

export interface ImpoundPaymentRepository {
  listHeldPage?(query: HeldPaymentQuery): Promise<HeldPaymentPage>;
  processExists(tenantId: string, processId: string): Promise<boolean>;
  findById(tenantId: string, intentId: string): Promise<ImpoundPaymentIntent | undefined>;
  listByProcess(tenantId: string, processId: string): Promise<readonly ImpoundPaymentIntent[]>;
  findLiveByProcess(tenantId: string, processId: string): Promise<ImpoundPaymentIntent | undefined>;
  // B-LEG-M03-06a — resolve a referência GLOBAL `patio:<intentId>` para a organização dona e a intenção, SEM `tenantId` de
  // entrada: o vínculo é o índice do evento `impound_payment_refs` (espelho de `billing_statement_refs`, sem RLS por desenho).
  resolveImpoundPaymentReference(ref: string): Promise<ResolvedImpoundPayment | null>;
  // B-LEG-M03-05a (fluxo 017) — a chave idempotente única por (organização, ator). Usada pela porta de memória.
  findByClientAction(tenantId: string, actorId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined>;
  // `undefined` = o processo não existe para a organização (→ 404). A trava vem ANTES de qualquer leitura de decisão.
  withProcessLock<T>(tenantId: string, processId: string, work: (scope: IntentWriteScope) => Promise<T>): Promise<T | undefined>;
}

// As leituras de OUTROS donos (processo e liberação: impound/release; devido: charging) que a memória usa.
export type MemoryImpoundPaymentSources = {
  readonly findPublicPayer?: (tenantId: string, processId: string) => Promise<PublicPaymentPayer | undefined>;
  readonly findYardAccount: (tenantId: string, yardId: string) => Promise<YardPaymentAccount | undefined>;
  readonly processState: (tenantId: string, processId: string) => Promise<ProcessReleaseState | undefined>;
  readonly settleableDue: (tenantId: string, processId: string, projection?: DueProjection) => Promise<SettleableDue | undefined>;
};

const LIVE_LINK = new Set<string>(LIVE_LINK_STATUSES);
const LIVE_INTENT = new Set<string>(LIVE_INTENT_STATUSES);

export class InMemoryImpoundPaymentRepository implements ImpoundPaymentRepository, ImpoundExpiryRepository {
  private readonly intents = new Map<string, ImpoundPaymentIntent>();
  private readonly refs = new Map<string, ImpoundPaymentRef>();
  private readonly outbox: PatioOutboxLine[] = [];
  private readonly outboxExpiry = new Map<string, { status: PatioChargeOutboxStatus; code?: string }>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private sources: MemoryImpoundPaymentSources) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return (await this.sources.processState(tenantId, processId)) !== undefined;
  }

  async findById(tenantId: string, intentId: string): Promise<ImpoundPaymentIntent | undefined> {
    const intent = this.intents.get(intentId);
    return intent && intent.tenantId === tenantId ? intent : undefined;
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly ImpoundPaymentIntent[]> {
    return [...this.intents.values()]
      .filter((intent) => intent.tenantId === tenantId && intent.processId === processId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async listHeldPage(query: HeldPaymentQuery): Promise<HeldPaymentPage> {
    const candidates = [...this.intents.values()]
      .filter(intent => intent.tenantId === query.tenantId && intent.heldCents > 0)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
    const processes = new Map<string, { plate: string | null } | undefined>();
    const visible: HeldPaymentRow[] = [];
    for (const intent of candidates) {
      if (!processes.has(intent.processId)) processes.set(intent.processId, await query.readProcess(intent.processId));
      const process = processes.get(intent.processId);
      if (process) visible.push({ intent, plate: process.plate });
    }
    return { items: visible.slice(query.offset, query.offset + query.limit), total: visible.length };
  }

  async hasOutstandingForYard(tenantId: string, yardId: string): Promise<boolean> {
    const processIds = new Set<string>();
    for (const intent of this.intents.values()) {
      if (intent.tenantId === tenantId && (LIVE_INTENT.has(intent.status) || intent.heldCents > 0)) {
        processIds.add(intent.processId);
      }
    }
    for (const processId of processIds) {
      if ((await this.sources.processState(tenantId, processId))?.yardId === yardId) return true;
    }
    return false;
  }

  async findLiveByProcess(tenantId: string, processId: string): Promise<ImpoundPaymentIntent | undefined> {
    return (await this.listByProcess(tenantId, processId)).find((intent) => LIVE_LINK.has(intent.status));
  }

  async resolveImpoundPaymentReference(ref: string): Promise<ResolvedImpoundPayment | null> {
    const intentId = ref.startsWith("patio:") ? ref.slice("patio:".length) : ref;
    const stored = this.refs.get(intentId);
    return stored ? { intentId: stored.intentId, tenantId: stored.tenantId } : null;
  }

  async findByClientAction(tenantId: string, actorId: string, clientActionId: string): Promise<ImpoundPaymentIntent | undefined> {
    return [...this.intents.values()].find(
      (intent) => intent.tenantId === tenantId && intent.createdBy === actorId && intent.clientActionId === clientActionId,
    );
  }

  private readonly payoutReservations = new Map<string, {
    readonly reservation: ImpoundPayoutReservation;
    readonly cancellation?: { readonly actorId: string; readonly at: Date; readonly reason: "reissue" };
  }>();

  async withProcessLock<T>(tenantId: string, processId: string, work: (scope: IntentWriteScope) => Promise<T>): Promise<T | undefined> {
    const key = `${tenantId}:${processId}`;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      const state = await this.sources.processState(tenantId, processId);
      if (!state) return undefined;
      const scope: IntentWriteScope = {
        ...this.scopeFor(tenantId, processId, state.yardId),
        validateReissue: (validate) => runAtomic(validate, true),
      };
      const runAtomic = async <R>(operation: () => Promise<R>, rollbackOnSuccess = false): Promise<R> => {
        const originals = await scope.listByProcess();
        const refs = new Map(originals.map(intent => [intent.id, this.refs.get(intent.id)]));
        const reservations = new Map(originals.map(intent => [intent.id, this.payoutReservations.get(intent.id)]));
        const restore = async () => {
          // Só este processo está sob a trava. Não reverta filas de outras organizações.
          for (const intent of await scope.listByProcess()) {
            if (refs.has(intent.id)) continue;
            this.intents.delete(intent.id);
            this.refs.delete(intent.id);
            this.outboxExpiry.delete(intent.id);
            this.payoutReservations.delete(intent.id);
            const index = this.outbox.findIndex(line => line.intentId === intent.id);
            if (index >= 0) this.outbox.splice(index, 1);
          }
          for (const intent of originals) {
            this.intents.set(intent.id, intent);
            const ref = refs.get(intent.id);
            if (ref) this.refs.set(intent.id, ref);
            const reservation = reservations.get(intent.id);
            if (reservation) this.payoutReservations.set(intent.id, reservation);
          }
        };
        let rollback = true;
        try {
          const result = await operation();
          rollback = rollbackOnSuccess;
          return result;
        } finally {
          if (rollback) await restore();
        }
      };
      const runWrite = () => runAtomic(() => work(scope));
      return state.yardId ? withMemoryYardLock(tenantId, state.yardId, runWrite) : runWrite();
    });
    this.locks.set(key, run);
    return run;
  }

  async listExpiryCandidates(tenantId: string, now: Date, retryBefore: Date, limit: number): Promise<readonly ImpoundPaymentIntent[]> {
    return [...this.intents.values()]
      .filter((intent) => intent.tenantId === tenantId && isExpiryDue(intent, now, retryBefore))
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime() || left.id.localeCompare(right.id))
      .slice(0, limit);
  }

  setExpiryOutboxForTests(intentId: string, status: PatioChargeOutboxStatus): void {
    this.outboxExpiry.set(intentId, { status });
  }

  expiryOutboxForTests(intentId: string) {
    return this.outboxExpiry.get(intentId);
  }

  readOnlineReference(tenantId: string, intentId: string): ImpoundPaymentRef | undefined {
    const ref = this.refs.get(intentId);
    return ref?.tenantId === tenantId ? ref : undefined;
  }

  readOnlineLedger(tenantId: string, intentId: string, operation: string, reference?: string) {
    return this.outbox.find(row => row.tenantId === tenantId && row.intentId === intentId)
      ?.ledgers.find(ledger => ledger.operation === operation && (!reference || ledger.externalReference === reference)) ?? null;
  }

  replaceOnlineIntent(next: ImpoundPaymentIntent, providerId: string): () => void {
    const original = this.intents.get(next.id);
    const ref = this.readOnlineReference(next.tenantId, next.id);
    if (!original || original.tenantId !== next.tenantId || !ref) throw new Error("Online intent is outside the unit.");
    this.intents.set(next.id, next);
    if (!ref.externalChargeId) this.refs.set(next.id, { ...ref, externalChargeId: providerId });
    return () => {
      this.intents.set(next.id, original);
      this.refs.set(next.id, ref);
    };
  }

  // ── só testes ──────────────────────────────────────────────────────────────────────────────────────────────
  setSourcesForTests(sources: MemoryImpoundPaymentSources): void {
    this.sources = sources;
  }

  seedIntentForTests(intent: ImpoundPaymentIntent): void {
    this.intents.set(intent.id, intent);
  }

  allIntentsForTests(): readonly ImpoundPaymentIntent[] {
    return [...this.intents.values()];
  }

  allRefsForTests(): readonly ImpoundPaymentRef[] {
    return [...this.refs.values()];
  }

  outboxForTests(): readonly PatioOutboxLine[] {
    return [...this.outbox];
  }

  payoutReservationsForTests() {
    return [...this.payoutReservations.entries()];
  }

  reset(): void {
    this.payoutReservations.clear();
    this.intents.clear();
    this.refs.clear();
    this.outbox.length = 0;
    this.outboxExpiry.clear();
    this.locks.clear();
  }

  private expiryScope(tenantId: string, processId: string): ImpoundExpiryWriteScope {
    const findIntent = async (intentId: string) => {
      const found = await this.findById(tenantId, intentId);
      return found?.processId === processId ? found : undefined;
    };
    const ownsAttempt = async (intent: ImpoundPaymentIntent) => {
      const current = await findIntent(intent.id);
      return current?.status === "cancel_requested" && current.paidCents === 0 &&
        current.updatedAt.getTime() === intent.updatedAt.getTime() && current.externalChargeId === intent.externalChargeId;
    };

    return {
      findIntent,
      closeUnsentCharges: async (intentId) => {
        const row = this.outboxExpiry.get(intentId);
        if (row?.status === "PENDING") this.outboxExpiry.set(intentId, { status: "FAILED", code: "intent_expired" });
        if (row?.status === "LEASED") return "leased";
        if (row?.status === "DONE" || (row?.status === "FAILED" && !row.code)) return "uncertain";
        return "clear";
      },
      requestCancellation: async (intent, now, actorId) => {
        const claimed = {
          ...intent, status: "cancel_requested", cancelReason: intent.cancelReason ?? "expire",
          updatedAt: now, updatedBy: actorId ?? intent.updatedBy,
        } as const;
        this.intents.set(intent.id, claimed);
        return claimed;
      },
      confirmCancellation: async (intent, now) => {
        if (!(await ownsAttempt(intent))) return false;
        this.intents.set(intent.id, { ...intent, status: "cancelled", updatedAt: now });
        const ref = this.refs.get(intent.id);
        if (ref) this.refs.set(intent.id, {
          ...ref, externalChargeId: intent.externalChargeId, watch: "none", nextCheckAt: undefined, watchUntil: undefined,
        });
        return true;
      },
      recordRecoveredCharge: async (intent, chargeId) => {
        if (!(await ownsAttempt(intent))) return;
        this.intents.set(intent.id, { ...intent, externalChargeId: chargeId });
        const ref = this.refs.get(intent.id);
        if (ref) this.refs.set(intent.id, { ...ref, externalChargeId: chargeId });
      },
    };
  }

  private scopeFor(tenantId: string, processId: string, yardId: string | undefined): IntentWriteScope {
    return {
      findYardAccount: async () => yardId ? this.sources.findYardAccount(tenantId, yardId) : undefined,
      findPublicPayer: async () => this.sources.findPublicPayer?.(tenantId, processId),
      readPublicAmounts: async (intentId, method) => {
        const ledger = this.readOnlineLedger(tenantId, intentId, "charge:" + method);
        return ledger && ledger.yardId === yardId ? {
          yardAmountCents: ledger.serviceDueCents,
          platformFeeCents: ledger.platformMarginCents,
          providerFeeCents: ledger.providerFeeCents,
          totalPayableCents: ledger.amountCents,
          currency: ledger.currency,
        } : undefined;
      },
      findPublicByAction: async (principalId, clientActionId) => [...this.intents.values()].find(intent =>
        intent.tenantId === tenantId && intent.processId === processId &&
        intent.publicPrincipalId === principalId && intent.clientActionId === clientActionId),
      loadReleaseState: () => this.sources.processState(tenantId, processId),
      settleableDue: (projection) => this.sources.settleableDue(tenantId, processId, projection),
      listByProcess: () => this.listByProcess(tenantId, processId),
      findByClientAction: (finderTenantId, actorId, clientActionId) => this.findByClientAction(finderTenantId, actorId, clientActionId),
      insertIntent: async (input) => {
        // Imita a UNIQUE parcial do banco (`impound_payment_intents_live_link_key`): um link aberto por processo.
        const clash = [...this.intents.values()].some(
          (intent) => intent.tenantId === input.tenantId && intent.processId === input.processId && LIVE_LINK.has(intent.status),
        );
        if (clash) {
          throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "payment_already_pending", "There is already an open payment link for this process.");
        }
        // Imita a UNIQUE parcial `impound_payment_intents_actor_action_client_key` (organização + ator + chave do cliente),
        // que só amarra linhas em que ator E chave existem. Sob corrida cross-process é o backstop do replay do serviço.
        if (input.clientActionId && input.actorId) {
          const reused = [...this.intents.values()].some(
            (intent) => intent.tenantId === input.tenantId && intent.createdBy === input.actorId && intent.clientActionId === input.clientActionId,
          );
          if (reused) {
            throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "client_action_id_reused", "This client_action_id was already used for another process.");
          }
        }
        const intent: ImpoundPaymentIntent = {
          id: input.id ?? randomUUID(),
          tenantId: input.tenantId,
          processId: input.processId,
          status: "pending",
          currency: input.currency,
          amountCents: input.amountCents,
          paidCents: 0,
          appliedCents: 0,
          heldCents: 0,
          refundedCents: 0,
          methods: input.methods,
          payerName: input.payerName,
          payerDocument: input.payerDocument,
          provider: input.provider,
          ...(input.providerSource && { providerSource: input.providerSource }),
          account: input.account,
          expiresAt: input.expiresAt,
          settledChargeIds: [],
          createdBy: input.actorId,
          ...(input.publicPrincipalId ? { publicPrincipalId: input.publicPrincipalId } : {}),
          updatedBy: input.actorId,
          clientActionId: input.clientActionId,
          ...(input.requestDigest ? { requestDigest: input.requestDigest } : {}),
          createdAt: input.occurredAt,
          updatedAt: input.occurredAt,
        };
        this.intents.set(intent.id, intent);
        return intent;
      },
      insertRef: async (ref) => {
        this.refs.set(ref.intentId, ref);
      },
      enqueue: async (line, payout) => {
        if (payout) this.payoutReservations.set(line.intentId, { reservation: payout });
        this.outbox.push(line);
        this.outboxExpiry.set(line.intentId, { status: "PENDING" });
      },
      releasePayoutReservation: async (intentId, actorId, now) => {
        const intent = await this.findById(tenantId, intentId);
        const reservation = this.payoutReservations.get(intentId);
        if (intent?.processId === processId && intent.status === "cancelled" && reservation && !reservation.cancellation) {
          this.payoutReservations.set(intentId, { ...reservation, cancellation: { actorId, at: now, reason: "reissue" } });
        }
      },
      checkReissueConstraints: async () => {},
      expiry: this.expiryScope(tenantId, processId),
    };
  }
}
