import { createHash } from "node:crypto";
import { stableRollbackEvent } from "./rollback.repository.js";
import {
  isCutoverEventType,
  validateCutoverEventMetadata,
  type CutoverEventType,
  type CutoverPhase,
} from "./cutover-events.js";
import { legacyReconciliationIntegrity, reconcileLegacySnapshot } from "./reconciliation.engine.js";
import { getLegacyReconciliationDimensions } from "./reconciliation.repository.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "./reconciliation.types.js";

export type RollbackScope = {
  readonly tenantId: string;
  readonly importBatchId: string;
  readonly rollbackId: string;
};

export type RollbackLedgerEvent = Partial<RollbackScope> & {
  readonly eventType: string;
  readonly metadata?: unknown;
  readonly sourceOccurredAt?: Date;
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

export function canRefreshFinanceAfterFreeze(status: RollbackStatus): boolean {
  return status === "WRITES_FROZEN" || status === "EVENTS_CAPTURED" ||
    status === "REENTRY_PENDING" || status === "REENTRY_CONFIRMED";
}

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

    if (phase === "AFTER_OPEN" && eventType === "FINANCE_APPROVED" && canRefreshFinanceAfterFreeze(status)) {
      continue;
    }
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

  constructor(
    readonly reason: "cutover_not_frozen" | "legacy_rollback_batch_conflict" | "legacy_rollback_not_approved" |
      "legacy_rollback_invalid_transition" | "idempotency_conflict" | "legacy_rollback_capture_invalid" |
      "legacy_rollback_confirmed_effect_replay" | "legacy_rollback_drain_pending" | "legacy_rollback_reconciliation_pending" |
      "legacy_rollback_finance_pending" | "legacy_rollback_dispatch_time_unknown",
    message: string = reason,
  ) {
    super(message);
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

export type RollbackFactKind = "custody" | "payment" | "fiscal" | "dispatch";
export type RollbackFactDecision = "REENTER_OLD" | "KEEP_ERP_CONFIRMED" | "FIX_FORWARD_ERP";
export type AfterOpenFact = {
  readonly sourceRef: string;
  readonly confirmed: boolean;
  readonly cents: number;
  readonly decision: RollbackFactDecision;
} & (
  | { readonly kind: Exclude<RollbackFactKind, "dispatch">; readonly occurredAt: string }
  | { readonly kind: "dispatch"; readonly confirmedAt?: string | null; readonly occurredAt?: string }
);

export type AfterOpenCapture = RollbackCapture & {
  readonly financeRequired: boolean;
  readonly facts: readonly { readonly factRef: string; readonly decision: RollbackFactDecision }[];
};

function utcMillis(value: string): number | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 19) === value.slice(0, 19)
    ? millis
    : undefined;
}

export function planAfterOpenCapture(
  scope: RollbackScope, t0: string, observations: readonly AfterOpenFact[],
): AfterOpenCapture {
  const start = utcMillis(t0);
  if (start === undefined) throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
  const facts = new Map<string, { kind: RollbackFactKind; occurredAt: string; cents: number; confirmed: boolean; decision: RollbackFactDecision }>();
  let cents = 0n;
  let financeRequired = false;
  for (const observation of observations) {
    const { sourceRef, cents: amount, kind, confirmed, decision } = observation;
    if (!Number.isSafeInteger(amount) ||
        !["custody", "payment", "fiscal", "dispatch"].includes(kind) || typeof sourceRef !== "string" || !sourceRef ||
        typeof confirmed !== "boolean" ||
        !["REENTER_OLD", "KEEP_ERP_CONFIRMED", "FIX_FORWARD_ERP"].includes(decision)) {
      throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
    }
    if (kind === "dispatch" && !confirmed) continue;
    const timestamp = observation.kind === "dispatch" ? observation.confirmedAt : observation.occurredAt;
    const occurredMs = timestamp == null ? undefined : utcMillis(timestamp);
    if (occurredMs === undefined) {
      if (kind === "dispatch") {
        throw new LegacyRollbackConflict("legacy_rollback_dispatch_time_unknown",
          "Há envio confirmado sem horário registrado. A captura permanece bloqueada e a organização continua congelada.");
      }
      throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
    }
    if (occurredMs < start) continue;
    const financial = kind === "payment" || kind === "fiscal";
    if ((financial || kind === "dispatch") && confirmed && decision === "REENTER_OLD") {
      throw new LegacyRollbackConflict("legacy_rollback_confirmed_effect_replay");
    }
    const factRef = rollbackDigest({ scope, kind, sourceRef });
    const normalized = { kind, occurredAt: new Date(occurredMs).toISOString(), cents: amount, confirmed, decision };
    const existing = facts.get(factRef);
    if (existing) {
      if (stableRollbackEvent(existing) !== stableRollbackEvent(normalized)) {
        throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
      }
      continue;
    }
    facts.set(factRef, normalized);
    cents += BigInt(amount);
    financeRequired ||= financial;
  }
  const totalCents = Number(cents);
  if (!Number.isSafeInteger(totalCents)) throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
  const ordered = [...facts].sort(([left], [right]) => left.localeCompare(right));
  const captureDigest = rollbackDigest({ scope, t0: new Date(start).toISOString(), facts: ordered });
  return {
    ...scope,
    captureRef: captureDigest,
    captureDigest,
    totalCents,
    financeRequired,
    factRefs: ordered.map(([factRef]) => factRef),
    facts: ordered.map(([factRef, { decision }]) => ({ factRef, decision })),
  };
}

function rollbackDigest(value: unknown): string {
  return createHash("sha256").update(stableRollbackEvent(value)).digest("hex");
}

const reentryInstructions: Record<RollbackFactDecision, string> = {
  REENTER_OLD: "Reentrar no sistema antigo e apresentar a referência da prova para confirmação pelo servidor.",
  KEEP_ERP_CONFIRMED: "Preservar o efeito confirmado no ERP. Não repetir pagamento, documento fiscal ou envio. Usar a referência do fato como destino.",
  FIX_FORWARD_ERP: "Tratar a correção no ERP pelo fluxo autorizado do domínio e confirmar o destino. Não executar reentrada automática.",
};

/** Manifesto somente leitura, formado exclusivamente pelos fatos e destinos do ledger.
 * Exportar não confirma reentrada nem produz efeito no sistema antigo. */
export function buildRollbackReentryPackage(
  scope: RollbackScope, phase: CutoverPhase, events: readonly RollbackLedgerEvent[], ledgerDigest: string | undefined,
) {
  if (phase !== "AFTER_OPEN") return null;
  const stored = readStoredAfterOpenCapture(scope, events);
  if (!stored) return null;
  const state = foldRollbackState(phase, events, stored.capture,
    readStoredAfterOpenReconciliation(scope, stored.capture, events));
  if (!ledgerDigest || !/^[a-f0-9]{64}$/.test(ledgerDigest)) invalidTransition();
  const destinations = new Map<string, string>();
  for (const event of events) {
    if (event.eventType !== "REENTRY_CONFIRMED") continue;
    const data = validateCutoverEventMetadata(event.eventType, event.metadata);
    destinations.set(String(data.factRef), String(data.destinationRef));
  }
  const facts = events.flatMap((event) => {
    if (event.eventType !== "REENTRY_PENDING") return [];
    const data = validateCutoverEventMetadata(event.eventType, event.metadata);
    const factRef = String(data.factRef);
    const decision = data.decisionCode as RollbackFactDecision;
    return [{ factRef, decision, instruction: reentryInstructions[decision], destinationRef: destinations.get(factRef) ?? null }];
  });
  const unsigned = {
    version: "legacy_rollback_reentry@1" as const,
    batchId: scope.importBatchId,
    rollbackId: scope.rollbackId,
    captureRef: stored.capture.captureRef,
    captureDigest: stored.capture.captureDigest,
    ledgerDigest,
    totalCents: stored.capture.totalCents,
    eventCount: state.captured,
    confirmedCount: state.confirmed,
    facts,
  };
  return { ...unsigned, integritySha256: rollbackDigest(unsigned) };
}

export type AfterOpenAction =
  | { readonly eventType: "WRITES_FROZEN" | "EVENTS_CAPTURED" | "FINALIZED" }
  | { readonly eventType: "REENTRY_CONFIRMED"; readonly factRef: string; readonly destinationRef: string };

type ReentryDecision = AfterOpenCapture["facts"][number];

export type AfterOpenResult = { readonly phase: "AFTER_OPEN"; readonly status: AfterOpenAction["eventType"] };

export type AfterOpenReconciliation = RollbackReconciliation & {
  readonly report: LegacyReconciliationReport;
  readonly measuredAt: Date;
  readonly reactivation: {
    readonly before: { readonly count: number; readonly digest: string };
    readonly after: { readonly count: number; readonly digest: string };
  };
};

type AfterOpenWrite = {
  readonly eventType: CutoverEventType;
  readonly metadata: Record<string, unknown>;
};

export type AfterOpenRollbackPorts = {
  readonly state: { readonly mode: string; readonly phase: string; readonly batchId: string; readonly t0: string | null } | null;
  readonly events: readonly RollbackLedgerEvent[];
  revalidateApprovals(financialRequired: boolean): Promise<boolean>;
  verifyDrain(frozenAt: Date): Promise<boolean>;
  readFacts(t0: string): Promise<readonly AfterOpenFact[]>;
  verifyReentry(fact: ReentryDecision, destinationRef: string): Promise<boolean>;
  readReconciliation(capture: RollbackCapture): Promise<AfterOpenReconciliation | undefined>;
  /** Mede a organização agora. Sem esta fonte a remedição fica recusada. */
  /** Sem medição, `unavailable` recebe a dimensão da carga que não tem como ser relida. */
  measureReconciliation?(
    capture: RollbackCapture, unavailable?: (dimension: string) => void,
  ): Promise<LegacyReconciliationSnapshot | undefined>;
  freezeWrites(): Promise<void>;
  append(
    writes: readonly AfterOpenWrite[], capture?: RollbackCapture, reconciliation?: RollbackReconciliation,
  ): Promise<void>;
};

export function readStoredAfterOpenCapture(scope: RollbackScope, events: readonly RollbackLedgerEvent[]) {
  const record = events.find(({ eventType }) => eventType === "EVENTS_CAPTURED");
  if (!record) return undefined;
  const data = validateCutoverEventMetadata(record.eventType, record.metadata);
  const factRefs = events.filter(({ eventType }) => eventType === "REENTRY_PENDING").map((event) => {
    const decision = validateCutoverEventMetadata(event.eventType, event.metadata);
    if (typeof decision.factRef !== "string") invalidTransition();
    return decision.factRef;
  });
  if (typeof data.captureRef !== "string" || typeof data.captureDigest !== "string" ||
      typeof data.totalCents !== "number" || data.eventCount !== factRefs.length ||
      (data.financeRequired !== 0 && data.financeRequired !== 1)) invalidTransition();
  return {
    capture: { ...scope, factRefs, captureRef: data.captureRef, captureDigest: data.captureDigest, totalCents: data.totalCents },
    financeRequired: data.financeRequired === 1,
    capturedAt: record.sourceOccurredAt,
  };
}

export function readStoredAfterOpenReconciliation(
  scope: RollbackScope, capture: RollbackCapture | undefined, events: readonly RollbackLedgerEvent[],
): RollbackReconciliation | undefined {
  const record = events.find(({ eventType }) => eventType === "RECONCILED");
  if (!record || !capture) return undefined;
  const data = validateCutoverEventMetadata(record.eventType, record.metadata);
  if (typeof data.reportRef !== "string" || typeof data.reportDigest !== "string" || data.blockerCount !== 0) invalidTransition();
  return {
    ...scope, captureDigest: capture.captureDigest, reportRef: data.reportRef,
    report: { batchId: scope.importBatchId, status: "ready", integritySha256: data.reportDigest, blockers: [] },
  };
}

function isReadyAfterOpenReport(report: LegacyReconciliationReport, batchId: string): boolean {
  const { integritySha256, ...unsigned } = report;
  const dimensions = getLegacyReconciliationDimensions(report.version);
  return report.batchId === batchId && report.status === "ready" &&
    Array.isArray(report.blockers) && report.blockers.length === 0 &&
    dimensions !== undefined && dimensions.every((dimension) => Object.hasOwn(unsigned, dimension) && unsigned[dimension] != null) &&
    legacyReconciliationIntegrity(unsigned) === integritySha256;
}

function sameReactivation(
  reactivation: AfterOpenReconciliation["reactivation"],
): boolean {
  const { before, after } = reactivation;
  return Number.isSafeInteger(before.count) && before.count >= 0 && before.count === after.count &&
    /^[a-f0-9]{64}$/.test(before.digest) && before.digest === after.digest;
}

export async function assertAfterOpenApprovals(
  ports: Pick<AfterOpenRollbackPorts, "events" | "revalidateApprovals">, financeRequired: boolean,
): Promise<void> {
  const hasFinanceStamp = ports.events.some(({ eventType }) => eventType === "FINANCE_APPROVED");
  if ((!financeRequired || hasFinanceStamp) && await ports.revalidateApprovals(financeRequired)) return;
  if (financeRequired && await ports.revalidateApprovals(false)) {
    throw new LegacyRollbackConflict("legacy_rollback_finance_pending",
      "Há pagamento ou documento fiscal pós-abertura. A volta permanece congelada até o carimbo vigente do Financeiro.");
  }
  throw new LegacyRollbackConflict("legacy_rollback_not_approved");
}

export async function prepareAfterOpenCapture(
  ports: Pick<AfterOpenRollbackPorts, "events" | "verifyDrain" | "readFacts" | "revalidateApprovals">,
  scope: RollbackScope,
  t0: string,
): Promise<AfterOpenCapture> {
  if (utcMillis(t0) === undefined) throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
  const frozenAt = ports.events.find(({ eventType }) => eventType === "WRITES_FROZEN")?.sourceOccurredAt;
  if (!frozenAt || !Number.isFinite(frozenAt.getTime()) || !await ports.verifyDrain(frozenAt)) {
    throw new LegacyRollbackConflict("legacy_rollback_drain_pending");
  }
  const capture = planAfterOpenCapture(scope, t0, await ports.readFacts(t0));
  await assertAfterOpenApprovals(ports, capture.financeRequired);
  return capture;
}

/** Remedir só cabe depois do congelamento e do destino de todos os fatos, com as alçadas ainda vivas:
 * a conciliação da carga é anterior à abertura e nunca serviria para concluir. */
export async function measureAfterOpenReconciliation(
  ports: Pick<AfterOpenRollbackPorts, "state" | "events" | "revalidateApprovals" | "measureReconciliation">,
  scope: RollbackScope,
): Promise<LegacyReconciliationReport> {
  const { state, events } = ports;
  if (state?.phase !== "AFTER_OPEN" || state.mode !== "FROZEN_FOR_ROLLBACK") throw new LegacyRollbackConflict("cutover_not_frozen");
  if (state.batchId !== scope.importBatchId) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
  const stored = readStoredAfterOpenCapture(scope, events);
  const current = foldRollbackState("AFTER_OPEN", events, stored?.capture,
    readStoredAfterOpenReconciliation(scope, stored?.capture, events));
  if (!stored || current.confirmed !== current.captured ||
      (current.status !== "EVENTS_CAPTURED" && current.status !== "REENTRY_CONFIRMED")) {
    throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
  }
  await assertAfterOpenApprovals(ports, stored.financeRequired);
  let unavailable: string | undefined;
  const snapshot = await ports.measureReconciliation?.(stored.capture, (dimension) => { unavailable = dimension; });
  if (!snapshot) {
    throw new LegacyRollbackConflict("legacy_rollback_reconciliation_pending",
      unavailable && `legacy_rollback_remeasure_unavailable:${unavailable}`);
  }
  if (snapshot.batchId !== scope.importBatchId) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
  return reconcileLegacySnapshot(snapshot);
}

export async function prepareAfterOpenFinalization(
  ports: Pick<AfterOpenRollbackPorts, "events" | "revalidateApprovals" | "readReconciliation">,
  scope: RollbackScope,
  stored: NonNullable<ReturnType<typeof readStoredAfterOpenCapture>>,
): Promise<AfterOpenReconciliation> {
  await assertAfterOpenApprovals(ports, stored.financeRequired);
  const report = await ports.readReconciliation(stored.capture);
  const lastDestination = ports.events.filter(({ eventType }) => eventType === "REENTRY_CONFIRMED").at(-1);
  const reconciledAfter = lastDestination?.sourceOccurredAt ?? stored.capturedAt;
  if (!report || !reconciledAfter || !(report.measuredAt.getTime() > reconciledAfter.getTime()) ||
      report.tenantId !== scope.tenantId || report.importBatchId !== scope.importBatchId ||
      report.rollbackId !== scope.rollbackId || report.captureDigest !== stored.capture.captureDigest ||
      !isReadyAfterOpenReport(report.report, scope.importBatchId) || !sameReactivation(report.reactivation)) {
    throw new LegacyRollbackConflict("legacy_rollback_reconciliation_pending");
  }

  const hasReconciledFinance = report.report.money.uniqueSettlements > 0 ||
    Object.values(report.report.money.totals).some(({ sourceCents, targetCents }) => sourceCents !== "0" || targetCents !== "0") ||
    (report.report.money.m03?.currencies.length ?? 0) > 0 ||
    report.report.fiscal.groups.some(({ sourceCount, targetCount }) => sourceCount > 0 || targetCount > 0) ||
    report.report.parity.some(({ sourceCents, targetCents }) => sourceCents !== "0" || targetCents !== "0");
  if (!stored.financeRequired && hasReconciledFinance) await assertAfterOpenApprovals(ports, true);
  return report;
}

/** The caller holds the organization lock and commits the ledger and policy together. */
export async function executeAfterOpenRollback(
  ports: AfterOpenRollbackPorts, scope: RollbackScope, action: AfterOpenAction,
): Promise<AfterOpenResult> {
  const { state, events } = ports;
  const expectedMode = action.eventType === "WRITES_FROZEN" ? "OPEN" : "FROZEN_FOR_ROLLBACK";
  if (state?.phase !== "AFTER_OPEN" || state.mode !== expectedMode || !state.t0) {
    throw new LegacyRollbackConflict("cutover_not_frozen");
  }
  if (utcMillis(state.t0) === undefined) throw new LegacyRollbackConflict("legacy_rollback_capture_invalid");
  if (state.batchId !== scope.importBatchId) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
  const stored = readStoredAfterOpenCapture(scope, events);
  const reconciliation = readStoredAfterOpenReconciliation(scope, stored?.capture, events);
  const current = foldRollbackState("AFTER_OPEN", events, stored?.capture, reconciliation);

  switch (action.eventType) {
    case "WRITES_FROZEN":
      if (current.status !== "GROUP_APPROVED" && current.status !== "FINANCE_APPROVED") break;
      if (!await ports.revalidateApprovals(false)) throw new LegacyRollbackConflict("legacy_rollback_not_approved");
      await ports.freezeWrites();
      await ports.append([{ eventType: action.eventType, metadata: {} }]);
      return { phase: "AFTER_OPEN", status: action.eventType };
    case "EVENTS_CAPTURED": {
      if (current.status !== "WRITES_FROZEN") break;
      const capture = await prepareAfterOpenCapture(ports, scope, state.t0);
      await ports.append([
        {
          eventType: action.eventType,
          metadata: {
            captureRef: capture.captureRef, captureDigest: capture.captureDigest,
            eventCount: capture.facts.length, totalCents: capture.totalCents, financeRequired: Number(capture.financeRequired),
          },
        },
        ...capture.facts.map(({ factRef, decision }) => ({
          eventType: "REENTRY_PENDING" as const, metadata: { factRef, decisionCode: decision },
        })),
      ], capture);
      return { phase: "AFTER_OPEN", status: action.eventType };
    }
    case "REENTRY_CONFIRMED": {
      if (!stored || (current.status !== "REENTRY_PENDING" && current.status !== "REENTRY_CONFIRMED")) break;
      const pending = events.find(({ eventType, metadata }) =>
        eventType === "REENTRY_PENDING" && validateCutoverEventMetadata(eventType, metadata).factRef === action.factRef);
      const alreadyConfirmed = events.some(({ eventType, metadata }) =>
        eventType === "REENTRY_CONFIRMED" && validateCutoverEventMetadata(eventType, metadata).factRef === action.factRef);
      if (!pending || alreadyConfirmed) break;
      await assertAfterOpenApprovals(ports, stored.financeRequired);
      const decision = validateCutoverEventMetadata(pending.eventType, pending.metadata).decisionCode as RollbackFactDecision;
      if (!await ports.verifyReentry({ factRef: action.factRef, decision }, action.destinationRef)) {
        throw new LegacyRollbackConflict("legacy_rollback_not_approved");
      }
      await ports.append([{
        eventType: action.eventType,
        metadata: { factRef: action.factRef, destinationRef: action.destinationRef, decisionCode: decision },
      }], stored.capture);
      return { phase: "AFTER_OPEN", status: action.eventType };
    }
    case "FINALIZED": {
      if (!stored || current.confirmed !== current.captured ||
          (current.status !== "EVENTS_CAPTURED" && current.status !== "REENTRY_CONFIRMED")) break;
      const report = await prepareAfterOpenFinalization(ports, scope, stored);
      const writes: AfterOpenWrite[] = [
        { eventType: "RECONCILED", metadata: { reportRef: report.reportRef, reportDigest: report.report.integritySha256, blockerCount: 0 } },
        { eventType: "FINALIZED", metadata: {} },
      ];
      // Validate binding and evidence before calling the persistence port.
      foldRollbackState("AFTER_OPEN", [
        ...events, ...writes.map((entry) => ({ ...scope, ...entry })),
      ], stored.capture, report);
      await ports.append(writes, stored.capture, report);
      return { phase: "AFTER_OPEN", status: action.eventType };
    }
  }
  throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
}
