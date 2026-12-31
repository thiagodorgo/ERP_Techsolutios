import { randomUUID } from "node:crypto";

import type { PaymentMethod } from "../subscription-billing/providers/payment/payment-provider.port.js";

// B-LEG-M03-05 05b2 — a porta de persistência e o dublê em memória do CONSUMIDOR da fila `patio_charge_create`.
// O despacho (patio-charge.dispatch.ts) conhece só esta interface e o `PaymentProviderPort`. Padrão claim–chamada–registro
// do B-ASS-08: o claim adquire a posse numa transação curta (PENDING → LEASED, `attempts+1`, `lease_until`), a chamada ao
// provedor roda FORA de transação, e o desfecho (DONE / reschedule / FAILED) é uma escrita curta comparando a posse.
// A posse é o `attempt` (monótono): toda escrita compara `status='LEASED' AND attempts = <attempt>` — posse perdida = 0 escrita.

export const PATIO_CHARGE_KIND = "patio_charge_create" as const;
export const PATIO_CHARGE_MAX_ATTEMPTS = 8;
export const PATIO_CHARGE_BACKOFF_MINUTES = [1, 5, 15, 60] as const;
export const PATIO_CHARGE_LEASE_MS = 60 * 1000;
// O Stripe esquece a chave de idempotência depois de 24 h. Uma hora antes disso a criação para.
export const IDEMPOTENCY_FENCE_MS = 23 * 60 * 60 * 1000;

export type PatioChargeOutboxStatus = "PENDING" | "LEASED" | "DONE" | "FAILED";

export type PatioChargeOutboxRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly ledgerId: string;
  readonly kind: typeof PATIO_CHARGE_KIND;
  readonly reference: string;
  readonly status: PatioChargeOutboxStatus;
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly leaseUntil: Date | null;
  readonly lastErrorCode: string | null;
};

/** Identidade imutável da posse adquirida pelo claim. Toda escrita posterior do despacho tem de apresentá-la. */
export type PatioChargeLease = {
  readonly attempt: number;
};

export function leaseOf(row: PatioChargeOutboxRow): PatioChargeLease {
  if (row.status !== "LEASED" || row.attempts < 1) throw new Error("unleased patio charge outbox row has no lease");
  return { attempt: row.attempts };
}

// O que o despacho precisa para chamar `createCharge` — vem do SERVIDOR (ledger + intenção lidos pela ref interna),
// nunca do corpo de uma linha nem de nenhum payload externo. `externalReference` é a idempotency key ESTÁVEL.
export type PatioChargeContext = {
  readonly tenantId: string;
  readonly intentId: string;
  readonly ledgerId: string;
  readonly provider: string;
  readonly amountCents: number;
  readonly platformMarginCents: number;
  readonly hasExternalPlatformMargin?: boolean;
  readonly method: PaymentMethod;
  /** Data de vencimento `YYYY-MM-DD`. */
  readonly dueDate: string;
  readonly externalReference: string;
  readonly payerName: string;
  readonly payerDocument: string;
  /** Cobrança já gravada na intenção ou no livro. Presente = nunca criar outra. */
  readonly externalChargeId?: string;
  /** Início da janela em que o provedor ainda reconhece a chave de idempotência. */
  readonly firstAttemptAt?: Date;
  readonly expiresAt?: Date;
};

export type PatioChargeDone = {
  readonly providerChargeId: string;
  readonly payUrl?: string;
  readonly pixCopyPaste?: string;
  readonly boletoLine?: string;
  readonly boletoUrl?: string;
};

export class PatioChargeIntentExpiredError extends Error {
  readonly code = "intent_expired";

  constructor() {
    super("Patio charge intent is no longer pending and valid.");
  }
}

export interface PatioChargeRepository {
  /** Transação curta: reclama a linha mais antiga elegível (PENDING vencida, ou LEASED com posse expirada — crash), e a marca
   * LEASED com `attempts+1` e `lease_until = now + leaseMs`. `null` se nada elegível. NUNCA faz rede. */
  claimNext(now: Date, leaseMs: number): Promise<PatioChargeOutboxRow | null>;
  /** Lê o contexto da cobrança (ledger + intenção) pela referência interna da linha. Falha se não existir/for de outra organização. */
  loadContext(row: PatioChargeOutboxRow, now?: Date): Promise<PatioChargeContext>;
  /** Confirma a posse numa transação curta imediatamente antes da chamada remota (narrow race). `false` = posse perdida. */
  confirmLease(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean>;
  /** DONE + grava o `provider_charge_id` no ledger (e o id/link no intente) numa transação. `false` = posse perdida. */
  markDone(row: PatioChargeOutboxRow, lease: PatioChargeLease, done: PatioChargeDone): Promise<boolean>;
  /** DONE só na fila: a cobrança e o link já estavam gravados. */
  markAlreadyCharged(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean>;
  /** Fecha a fila e a intenção juntas ao receber uma sessão Stripe expirada. */
  markExpired(row: PatioChargeOutboxRow, lease: PatioChargeLease, context: PatioChargeContext, chargeId: string): Promise<boolean>;
  /** Volta a PENDING com nova janela (retry de erro transitório / 429). */
  reschedule(row: PatioChargeOutboxRow, lease: PatioChargeLease, nextAttemptAt: Date, errorCode: string): Promise<boolean>;
  /** FAILED definitivo após esgotar as tentativas. */
  markFailed(row: PatioChargeOutboxRow, lease: PatioChargeLease, errorCode: string): Promise<boolean>;
}

export function patioBackoffMsForAttempt(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), PATIO_CHARGE_BACKOFF_MINUTES.length - 1);
  return PATIO_CHARGE_BACKOFF_MINUTES[index]! * 60 * 1000;
}

// ── dublê em memória (testes memória, sem banco e sem rede) ───────────────────────────────

export class InMemoryPatioChargeRepository implements PatioChargeRepository {
  private readonly rows = new Map<string, PatioChargeOutboxRow>();
  private readonly contexts = new Map<string, PatioChargeContext>();
  private readonly firstAttempts = new Map<string, Date>();
  readonly done: Array<{ ledgerId: string; done: PatioChargeDone }> = [];
  readonly reschedules: Array<{ ledgerId: string; nextAttemptAt: Date; errorCode: string }> = [];
  readonly failed: Array<{ ledgerId: string; errorCode: string }> = [];
  /** A ordem em que as linhas foram reclamadas (começa em 1). */
  readonly claimedLedgerIds: string[] = [];

  add(context: PatioChargeContext, now: Date): PatioChargeOutboxRow {
    const row: PatioChargeOutboxRow = {
      id: randomUUID(),
      tenantId: context.tenantId,
      ledgerId: context.ledgerId,
      kind: PATIO_CHARGE_KIND,
      reference: `patio:${context.intentId}`,
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: now,
      leaseUntil: null,
      lastErrorCode: null,
    };
    this.rows.set(row.id, row);
    this.contexts.set(context.ledgerId, context);
    return row;
  }

  get(id: string): PatioChargeOutboxRow | undefined {
    return this.rows.get(id);
  }

  getByLedger(ledgerId: string): PatioChargeOutboxRow | undefined {
    for (const row of this.rows.values()) if (row.ledgerId === ledgerId) return row;
    return undefined;
  }

  async claimNext(now: Date, leaseMs: number): Promise<PatioChargeOutboxRow | null> {
    for (const [id, row] of this.rows) {
      const eligible =
        (row.status === "PENDING" && row.nextAttemptAt.getTime() <= now.getTime()) ||
        (row.status === "LEASED" && row.leaseUntil !== null && row.leaseUntil.getTime() <= now.getTime());
      if (!eligible) continue;
      if (row.attempts >= PATIO_CHARGE_MAX_ATTEMPTS) {
        if (row.status === "LEASED") {
          this.rows.set(id, { ...row, status: "FAILED", leaseUntil: null, lastErrorCode: "lease_expired" });
          this.failed.push({ ledgerId: row.ledgerId, errorCode: "lease_expired" });
        }
        continue;
      }
      const claimed: PatioChargeOutboxRow = {
        ...row,
        status: "LEASED",
        attempts: row.attempts + 1,
        leaseUntil: new Date(now.getTime() + leaseMs),
      };
      this.rows.set(id, claimed);
      if (!this.firstAttempts.has(id)) this.firstAttempts.set(id, now);
      this.claimedLedgerIds.push(claimed.ledgerId);
      return claimed;
    }
    return null;
  }

  async loadContext(row: PatioChargeOutboxRow): Promise<PatioChargeContext> {
    const context = this.contexts.get(row.ledgerId);
    if (!context || context.tenantId !== row.tenantId) throw new Error("Patio charge context not found.");
    return { firstAttemptAt: this.firstAttempts.get(row.id), ...context };
  }

  async confirmLease(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean> {
    const current = this.rows.get(row.id);
    return current?.status === "LEASED" && current.attempts === lease.attempt;
  }

  async markDone(row: PatioChargeOutboxRow, lease: PatioChargeLease, done: PatioChargeDone): Promise<boolean> {
    if (!(await this.confirmLease(row, lease))) return false;
    const current = this.rows.get(row.id)!;
    this.rows.set(row.id, { ...current, status: "DONE", leaseUntil: null });
    this.done.push({ ledgerId: row.ledgerId, done: { ...done } });
    return true;
  }

  async markAlreadyCharged(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean> {
    if (!(await this.confirmLease(row, lease))) return false;
    this.rows.set(row.id, { ...this.rows.get(row.id)!, status: "DONE", leaseUntil: null });
    return true;
  }

  async reschedule(row: PatioChargeOutboxRow, lease: PatioChargeLease, nextAttemptAt: Date, errorCode: string): Promise<boolean> {
    if (!(await this.confirmLease(row, lease))) return false;
    const current = this.rows.get(row.id)!;
    this.rows.set(row.id, { ...current, status: "PENDING", leaseUntil: null, nextAttemptAt, lastErrorCode: errorCode });
    this.reschedules.push({ ledgerId: row.ledgerId, nextAttemptAt, errorCode });
    return true;
  }

  markExpired(row: PatioChargeOutboxRow, lease: PatioChargeLease, _context: PatioChargeContext, _chargeId: string): Promise<boolean> {
    return this.markFailed(row, lease, "provider_session_expired");
  }

  async markFailed(row: PatioChargeOutboxRow, lease: PatioChargeLease, errorCode: string): Promise<boolean> {
    if (!(await this.confirmLease(row, lease))) return false;
    const current = this.rows.get(row.id)!;
    this.rows.set(row.id, { ...current, status: "FAILED", leaseUntil: null, lastErrorCode: errorCode });
    this.failed.push({ ledgerId: row.ledgerId, errorCode });
    return true;
  }
}