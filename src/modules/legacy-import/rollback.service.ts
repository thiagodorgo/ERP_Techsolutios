import {
  isCutoverEventType,
  validateCutoverEventMetadata,
  type CutoverEventType,
  type CutoverPhase,
} from "./cutover-events.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";

export type RollbackScope = {
  readonly tenantId: string;
  readonly importBatchId: string;
  readonly rollbackId: string;
};

type RollbackLedgerEvent = Partial<RollbackScope> & {
  readonly eventType: string;
  readonly metadata?: unknown;
};

export type RollbackCapture = RollbackScope & {
  readonly captureRef: string;
  readonly captureDigest: string;
  readonly totalCents: number;
  readonly factRefs: readonly string[];
};

export type RollbackReconciliation = RollbackScope & {
  readonly reportRef: string;
  readonly captureDigest: string;
  readonly report: Pick<LegacyReconciliationReport, "batchId" | "status" | "integritySha256" | "blockers">;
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

/** Folds persisted events against the capture and reconciliation read by the caller
 * in the cutover unit of work. This function performs no operational actions.
 */
export function foldRollbackState(
  phase: CutoverPhase,
  events: readonly RollbackLedgerEvent[],
  capture?: RollbackCapture,
  reconciliation?: RollbackReconciliation,
): LegacyRollbackState {
  let status: RollbackStatus = "NOT_REQUESTED";
  let capturedFacts = new Set<string>();
  const pending = new Map<string, string>();
  const confirmed = new Set<string>();

  for (const { eventType, metadata = {}, tenantId, importBatchId, rollbackId } of events) {
    if (!isCutoverEventType(phase, eventType)) invalidTransition();
    if (capture && (
      tenantId !== capture.tenantId || importBatchId !== capture.importBatchId || rollbackId !== capture.rollbackId
    )) invalidTransition();
    const data = validateCutoverEventMetadata(eventType, metadata);
    if (eventType === "PREOPEN_READY" && typeof data.rehearsalRef !== "string") invalidTransition();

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
        case "EVENTS_CAPTURED": {
          if (status !== "WRITES_FROZEN" || !capture || typeof data.captureRef !== "string"
            || data.captureRef !== capture.captureRef
            || typeof data.captureDigest !== "string" || data.captureDigest !== capture.captureDigest
            || typeof data.totalCents !== "number" || data.totalCents !== capture.totalCents) invalidTransition();
          capturedFacts = new Set(capture.factRefs);
          if (data.eventCount !== capturedFacts.size || capturedFacts.size !== capture.factRefs.length) invalidTransition();
          break;
        }
        case "REENTRY_PENDING":
          if ((status !== "EVENTS_CAPTURED" && status !== "REENTRY_PENDING")
            || typeof data.factRef !== "string" || typeof data.decisionCode !== "string"
            || !capturedFacts.has(data.factRef) || pending.has(data.factRef)) invalidTransition();
          pending.set(data.factRef, data.decisionCode);
          break;
        case "REENTRY_CONFIRMED":
          if ((status !== "REENTRY_PENDING" && status !== "REENTRY_CONFIRMED")
            || pending.size !== capturedFacts.size || typeof data.factRef !== "string"
            || typeof data.destinationRef !== "string" || typeof data.decisionCode !== "string"
            || pending.get(data.factRef) !== data.decisionCode || confirmed.has(data.factRef)) invalidTransition();
          confirmed.add(data.factRef);
          break;
        case "RECONCILED": {
          const expected = capturedFacts.size === 0 ? "EVENTS_CAPTURED" : "REENTRY_CONFIRMED";
          if (status !== expected || confirmed.size !== capturedFacts.size || data.blockerCount !== 0) invalidTransition();
          if (!reconciliation || !capture
            || reconciliation.tenantId !== capture.tenantId
            || reconciliation.importBatchId !== capture.importBatchId
            || reconciliation.rollbackId !== capture.rollbackId
            || reconciliation.captureDigest !== capture.captureDigest) invalidTransition();
          const { report } = reconciliation;
          if (report.batchId !== capture.importBatchId || report.status !== "ready" || report.blockers.length !== 0
            || typeof data.reportRef !== "string" || data.reportRef !== reconciliation.reportRef
            || typeof data.reportDigest !== "string" || data.reportDigest !== report.integritySha256) invalidTransition();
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

  return { phase, status, captured: capturedFacts.size, confirmed: confirmed.size };
}

export type RollbackExecuteScope = RollbackScope;

export class LegacyRollbackConflict extends Error {
  readonly code = "CONFLICT";
  readonly statusCode = 409;

  constructor(readonly reason: "cutover_not_frozen" | "legacy_rollback_batch_conflict" | "legacy_rollback_not_approved" |
    "legacy_rollback_invalid_transition" | "idempotency_conflict") {
    super(reason);
  }
}

/** Portas de efeito da volta. O chamador mantém uma única unidade transacional,
 * com a trava exclusiva da virada, para a atomicidade (CA-2812-2). */
export type RollbackExecutePorts = {
  readEvents(): Promise<readonly RollbackLedgerEvent[]>;
  append(eventType: CutoverEventType, metadata: Record<string, unknown>): Promise<void>;
  readCurrentCutover(): Promise<{ readonly mode: string; readonly phase: string; readonly batchId: string } | undefined>;
  revalidateApprovals(): Promise<boolean>;
  markBatchRolledBack(tenantId: string, batchId: string): Promise<void>;
  deactivateCutover(tenantId: string): Promise<void>;
};

/** A execução lógica e os atos de reabertura são etapas distintas do ledger. */
export async function executeBeforeOpenRollback(
  ports: RollbackExecutePorts,
  scope: RollbackExecuteScope,
): Promise<{ readonly status: "executed"; readonly phase: "BEFORE_OPEN" }> {
  const cutover = await ports.readCurrentCutover();
  if (cutover?.mode !== "FROZEN_FOR_LOAD" || cutover.phase !== "BEFORE_OPEN") {
    throw new LegacyRollbackConflict("cutover_not_frozen");
  }
  if (cutover.batchId !== scope.importBatchId) {
    throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
  }
  const events = await ports.readEvents();
  const folded = foldRollbackState("BEFORE_OPEN", events);
  if (folded.status !== "PREOPEN_READY" || !await ports.revalidateApprovals()) {
    throw new LegacyRollbackConflict("legacy_rollback_not_approved");
  }
  await ports.append("PREOPEN_EXECUTED", {});
  await ports.markBatchRolledBack(scope.tenantId, scope.importBatchId);
  await ports.deactivateCutover(scope.tenantId);
  return { status: "executed", phase: "BEFORE_OPEN" };
}

export type BeforeOpenReopeningAction =
  | { readonly eventType: "LEGACY_REOPEN_AUTHORIZED" | "FINALIZED" }
  | { readonly eventType: "LEGACY_REOPEN_CONFIRMED"; readonly confirmationRef: string };

export type BeforeOpenReopeningPorts = Pick<RollbackExecutePorts, "readCurrentCutover" | "readEvents" | "append"> & {
  revalidateGroupManager(): Promise<boolean>;
  verifyTechnicalConfirmation(confirmationRef: string): Promise<boolean>;
};

export async function advanceBeforeOpenReopening(
  ports: BeforeOpenReopeningPorts, scope: RollbackScope, action: BeforeOpenReopeningAction,
): Promise<{ readonly phase: "BEFORE_OPEN"; readonly status: BeforeOpenReopeningAction["eventType"] }> {
  const cutover = await ports.readCurrentCutover();
  if (cutover?.mode !== "FROZEN_FOR_ROLLBACK" || cutover.phase !== "BEFORE_OPEN") {
    throw new LegacyRollbackConflict("cutover_not_frozen");
  }
  if (cutover.batchId !== scope.importBatchId) {
    throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
  }
  const { status } = foldRollbackState("BEFORE_OPEN", await ports.readEvents());
  if (beforeOpenTransitions[status] !== action.eventType) {
    throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
  }
  const metadata: Record<string, unknown> = {};
  if (action.eventType === "LEGACY_REOPEN_AUTHORIZED" && !await ports.revalidateGroupManager()) {
    throw new LegacyRollbackConflict("legacy_rollback_not_approved");
  }
  if (action.eventType === "LEGACY_REOPEN_CONFIRMED") {
    metadata.confirmationRef = action.confirmationRef;
    validateCutoverEventMetadata(action.eventType, metadata);
    if (!await ports.verifyTechnicalConfirmation(action.confirmationRef)) {
      throw new LegacyRollbackConflict("legacy_rollback_not_approved");
    }
  }
  await ports.append(action.eventType, metadata);
  return { phase: "BEFORE_OPEN", status: action.eventType };
}
