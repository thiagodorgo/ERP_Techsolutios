export const RECOVERY_PER_TENANT = 5;
export const RECOVERY_PER_TICK = 20;
export const RECOVERY_PAGES_PER_CLAIM = 5;
export const RECOVERY_TICK_BUDGET_MS = 90_000;
export const RECOVERY_FINAL_RETRIES = 2;
// Tempo para uma leitura interrompida perto do prazo terminar antes de dar lugar à leitura final.
export const RECOVERY_OVERDUE_GRACE_MS = 15 * 60_000;
export const RECOVERY_LEASE_MS = 120_000;
export const RECOVERY_WINDOW_MS = 30 * 24 * 60 * 60_000;

const RETRY_MINUTES = [15, 30, 60, 120, 240, 480, 1440] as const;
export const RECOVERY_WATCHABLE_STATUSES: readonly string[] = ["pending", "cancel_requested", "cancelled", "expired", "funds_held", "disputed"];

// Marcadores internos que nunca são enviados ao provedor como starting_after.
export const RECOVERY_SCAN_START = "start";
export const RECOVERY_SCAN_COMPLETE = "complete";
// A leitura acabou, mas a referência ainda precisa passar pela decisão de A.
export const RECOVERY_SCAN_READ = "read";

/** A posição de aplicação vive no próprio evento, para um pendente não segurar os demais. */
export type RecoveryScanEvent = Readonly<{
  eventId: string;
  occurredAt: string;
  /** O ingresso já gravou o recibo. */
  received?: boolean;
  /** A reconciliação já deu resultado final. */
  applied?: boolean;
  /** Quantos eventos estavam aplicados quando este não avançou. */
  tried?: number;
}>;
export type RecoveryScan = Readonly<{
  cursor: string;
  from: Date;
  through: Date;
  events?: readonly RecoveryScanEvent[];
}>;

type RecoveryRepair = Readonly<{
  settlementId: string;
  providerChargeId: string;
  providerIntentId: string;
  provedAt: Date;
}>;

type RecoveryCandidate = Readonly<{ kind: "A"; resourceId: string }>
  | (Readonly<{ kind: "B"; resourceId: string }> & RecoveryRepair);

type SelectionInput = Readonly<{
  status: string;
  nextCheckAt: Date | null;
  closedAt?: Date | null;
  intentChargeId?: string | null;
  ledgerChargeId?: string | null;
  refChargeId?: string | null;
  scanComplete?: boolean;
  /** Há leitura aberta para este recurso. */
  scanOpen?: boolean;
  repair?: RecoveryRepair;
}>;

export function recoveryCandidate(input: SelectionInput, now: Date): RecoveryCandidate | null {
  if (input.closedAt || (input.nextCheckAt && !(input.nextCheckAt <= now))) return null;
  const resourceId = input.intentChargeId || input.ledgerChargeId || input.refChargeId;
  if (!resourceId || !/^(pi|cs)_[A-Za-z0-9_]+$/.test(resourceId)) return null;
  // Um estorno pode reverter a intenção no meio da leitura. Os eventos seguintes ainda precisam entrar.
  if (!input.scanComplete && (input.status === "settled" || (input.scanOpen && input.status === "reversed") ||
      RECOVERY_WATCHABLE_STATUSES.includes(input.status))) {
    return { kind: "A", resourceId };
  }
  return input.status === "settled" && input.repair ? { kind: "B", resourceId, ...input.repair } : null;
}

export type RecoveryClaim = RecoveryCandidate & Readonly<{
  tenantId: string;
  yardId: string;
  intentId: string;
  externalReference: string;
  paymentConnectionId: string | null;
  paymentGroupId: string | null;
  paymentGroupConnectionId: string | null;
  token: string;
  leaseUntil: Date;
  attempts: number;
  createdAt: Date;
  expiresAt: Date;
  watchUntil: Date;
  scan: RecoveryScan | null;
}>;

export type RecoveryReviewReason = "event_unproven" | "event_outside_retention" | "provider_unavailable" | "fee_incomplete";

/** `after` é o marcador gravado quando o desfecho troca o cursor. Sem ele, o cursor continua o mesmo. */
export type RecoveryOutcome =
  | Readonly<{ kind: "retry"; retryAfterMs?: number; scan?: RecoveryScan; after?: string; scanPhase?: "watch" | "final" }>
  | Readonly<{ kind: "rescan"; retryAfterMs?: number; scan?: RecoveryScan; after?: string }>
  | Readonly<{ kind: "page"; scan: RecoveryScan; after?: string | null }>
  | Readonly<{ kind: "close" }>
  | Readonly<{ kind: "review"; reason: RecoveryReviewReason }>
  | Readonly<{ kind: "handoff"; completed: Pick<RecoveryScan, "from" | "through"> }>
  | Readonly<{ kind: "release" }>;

export interface RecoveryRepository {
  notifyReviews?(tenantId: string): Promise<void>;
  /** Menor prazo já vencido para iniciar a rotação sem tomar posse. */
  oldestDue?(tenantId: string): Promise<Date | null>;
  /** Lote por organização. Só referências elegíveis sem data recebem o rearme inicial. */
  rearm(tenantId: string): Promise<number>;
  /** Posse de uma referência vencida em ordem de prazo/ID. A transação termina antes de qualquer chamada externa. */
  claimNext(tenantId: string): Promise<RecoveryClaim | null>;
  /** Fixa o início da leitura, avança uma página ou grava a posição de um evento, mantendo a posse. Grava também as tentativas da posse. */
  checkpointPage(claim: RecoveryClaim, scan: RecoveryScan, after: string | null): Promise<boolean>;
  /** A orquestração decide o desfecho após reler o produto. Escritas recusam posse antiga ou vencida. */
  finish(claim: RecoveryClaim, outcome: RecoveryOutcome): Promise<boolean>;
}

export function recoverySchedule(outcome: RecoveryOutcome, attempts: number, now: Date, watchUntil: Date) {
  const empty = { attempts, nextCheckAt: null, scan: null, closedAt: null, reviewReason: null };
  const after = "retryAfterMs" in outcome ? outcome.retryAfterMs ?? 0 : 0;
  const retryAfter = Number.isFinite(after) && after > 0 ? after : 0;
  switch (outcome.kind) {
    case "rescan": return { ...empty, nextCheckAt: new Date(+now + retryAfter), scan: outcome.scan ?? null };
    case "release": return empty;
    case "handoff": return { ...empty, nextCheckAt: now, scan: { ...outcome.completed, cursor: RECOVERY_SCAN_COMPLETE } };
    case "page": return { ...empty, scan: outcome.scan, nextCheckAt: new Date(+now + RETRY_MINUTES[0] * 60_000) };
    case "close": return { ...empty, closedAt: now };
    case "review": return { ...empty, closedAt: now, reviewReason: outcome.reason };
    case "retry": {
      if (!outcome.scanPhase && now >= watchUntil) {
        return { ...empty, closedAt: now, reviewReason: "event_unproven" as const };
      }
      const backoff = RETRY_MINUTES[Math.min(attempts, RETRY_MINUTES.length - 1)]! * 60_000;
      const due = outcome.scanPhase === "final" ? +now + backoff : Math.min(+now + backoff, +watchUntil);
      const next = Math.max(due, +now + retryAfter);
      return { ...empty, attempts: attempts + 1, nextCheckAt: new Date(next), scan: outcome.scan ?? null };
    }
  }
}
