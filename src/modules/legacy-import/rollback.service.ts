import {
  isCutoverEventType,
  validateCutoverEventMetadata,
  type CutoverEventType,
  type CutoverPhase,
} from "./cutover-events.js";

type RollbackLedgerEvent = {
  readonly eventType: string;
  readonly metadata?: unknown;
};

type RollbackStatus = "NOT_REQUESTED" | CutoverEventType;

export type LegacyRollbackState = {
  readonly phase: CutoverPhase;
  readonly status: RollbackStatus;
  readonly captured: number;
  readonly confirmed: number;
};

const initialTransitions: Partial<Record<RollbackStatus, CutoverEventType>> = {
  NOT_REQUESTED: "REQUESTED",
  REQUESTED: "PLATFORM_APPROVED",
  PLATFORM_APPROVED: "GROUP_APPROVED",
};

const beforeOpenTransitions: Partial<Record<RollbackStatus, CutoverEventType>> = {
  PREOPEN_READY: "PREOPEN_EXECUTED",
  PREOPEN_EXECUTED: "LEGACY_REOPEN_AUTHORIZED",
  LEGACY_REOPEN_AUTHORIZED: "LEGACY_REOPEN_CONFIRMED",
  LEGACY_REOPEN_CONFIRMED: "FINALIZED",
};

function invalidTransition(): never {
  throw new Error("legacy_rollback_invalid_transition");
}

/** Folds events in persisted sequence order. Live authority and reconciliation provenance
 * belong to the caller that appends events in the cutover unit of work.
 */
export function foldRollbackState(phase: CutoverPhase, events: readonly RollbackLedgerEvent[]): LegacyRollbackState {
  let status: RollbackStatus = "NOT_REQUESTED";
  let captured = 0;
  const pending = new Map<string, string>();
  const confirmed = new Set<string>();

  for (const { eventType, metadata = {} } of events) {
    if (!isCutoverEventType(phase, eventType)) invalidTransition();
    const data = validateCutoverEventMetadata(eventType, metadata);

    const initial: CutoverEventType | undefined = initialTransitions[status];
    if (initial !== undefined) {
      if (eventType !== initial) invalidTransition();
    } else if (status === "GROUP_APPROVED" || status === "FINANCE_APPROVED") {
      const next = phase === "BEFORE_OPEN" ? "PREOPEN_READY" : "WRITES_FROZEN";
      const optionalFinance = status === "GROUP_APPROVED" && eventType === "FINANCE_APPROVED";
      if (eventType !== next && !optionalFinance) invalidTransition();
    } else if (phase === "BEFORE_OPEN") {
      if (eventType !== beforeOpenTransitions[status]) invalidTransition();
    } else {
      switch (eventType) {
        case "EVENTS_CAPTURED":
          if (status !== "WRITES_FROZEN" || typeof data.eventCount !== "number") invalidTransition();
          captured = data.eventCount;
          break;
        case "REENTRY_PENDING":
          if ((status !== "EVENTS_CAPTURED" && status !== "REENTRY_PENDING")
            || typeof data.factRef !== "string" || typeof data.decisionCode !== "string"
            || pending.size >= captured || pending.has(data.factRef)) invalidTransition();
          pending.set(data.factRef, data.decisionCode);
          break;
        case "REENTRY_CONFIRMED":
          if ((status !== "REENTRY_PENDING" && status !== "REENTRY_CONFIRMED")
            || pending.size !== captured || typeof data.factRef !== "string"
            || typeof data.destinationRef !== "string" || typeof data.decisionCode !== "string"
            || pending.get(data.factRef) !== data.decisionCode || confirmed.has(data.factRef)) invalidTransition();
          confirmed.add(data.factRef);
          break;
        case "RECONCILED": {
          const expected = captured === 0 ? "EVENTS_CAPTURED" : "REENTRY_CONFIRMED";
          if (status !== expected || confirmed.size !== captured || data.blockerCount !== 0) invalidTransition();
          break;
        }
        case "FINALIZED":
          if (status !== "RECONCILED") invalidTransition();
          break;
        default:
          invalidTransition();
      }
    }
    status = eventType;
  }

  return { phase, status, captured, confirmed: confirmed.size };
}
