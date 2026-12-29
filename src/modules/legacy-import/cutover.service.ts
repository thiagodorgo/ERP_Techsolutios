import { computeCutoverWindow, createCutoverReadinessVerifier, validateCutoverReadiness } from "./cutover-gates.js";
import type { BoundCutoverOrigin, CutoverGateReport, CutoverIdentity, ReadCutoverOrigins } from "./cutover-origins.js";
import type {
  CutoverDryRunInput,
  CutoverRehearsalMeasurement,
  CutoverStateInput,
  CutoverStateObservation,
  CutoverStatePort,
} from "./cutover-state.port.js";

const identityFields: Record<keyof CutoverIdentity, true> = {
  batch_ref: true,
  snapshot_sha256: true,
  manifest_sha256: true,
  approved_head: true,
  contract_version: true,
  transformer_version: true,
};
const identityKeys = Object.keys(identityFields) as (keyof CutoverIdentity)[];

type EvidenceName = "phase" | "t0" | "write_lock" | "rehearsal_measurement";
type EvidenceBlocker = `${EvidenceName}_${"missing" | "identity_mismatch"}`;
type StateBlocker = EvidenceBlocker | "cutover_state_read_failed" | "phase_mismatch"
  | "t0_invalid" | "write_lock_not_held" | "rehearsal_measurement_invalid";

type StateBlock = { readonly status: "blocked"; readonly reason: StateBlocker };
type MeasuredState = {
  readonly status: "measured";
  readonly reason?: never;
  readonly state: Required<CutoverStateObservation>;
  readonly rtoMs: number;
};

function checkOrigin<T, Name extends EvidenceName>(
  origin: BoundCutoverOrigin<T> | undefined,
  expected: CutoverIdentity,
  name: Name,
): { readonly origin: BoundCutoverOrigin<T> } | {
  readonly status: "blocked";
  readonly reason: `${Name}_${"missing" | "identity_mismatch"}`;
} {
  if (origin?.content == null) return { status: "blocked", reason: `${name}_missing` };
  const received = origin.identity;
  if (!received || !identityKeys.every((key) => typeof expected[key] === "string" && received[key] === expected[key])) {
    return { status: "blocked", reason: `${name}_identity_mismatch` };
  }
  return { origin };
}

function measuredRto(measurement: CutoverRehearsalMeasurement): number | undefined {
  const { execution_ref, phase_durations_ms, tests_and_acceptance_ms, agreed_window_ms } = measurement;
  if (typeof execution_ref !== "string" || !execution_ref.trim() || execution_ref !== execution_ref.trim()
      || !Array.isArray(phase_durations_ms) || !Number.isSafeInteger(agreed_window_ms) || agreed_window_ms < 0) return;
  const durations = [...phase_durations_ms];
  try {
    computeCutoverWindow(durations, tests_and_acceptance_ms);
  } catch {
    return;
  }
  // RTO total da execução, em ms. O gate 14 calcula a janela com margem própria.
  const total = durations.reduce((sum, duration) => sum + duration, 0);
  return Number.isSafeInteger(total) ? total : undefined;
}

type ReturnRequirements = {
  readonly status: "ready";
  readonly reason?: never;
  readonly state: Omit<Required<CutoverStateObservation>, "rehearsal">;
};

/** A leitura é única. Cada evidência é validada para compor o diagnóstico do ensaio. */
async function readEvidence<UnitOfWork>(source: CutoverStatePort<UnitOfWork>, input: CutoverStateInput<UnitOfWork>) {
  const { unitOfWork, tenantId, identity, expectedPhase } = input;
  let observed: CutoverStateObservation | undefined;
  try {
    observed = await source.readUnderLock(unitOfWork, tenantId);
  } catch {
    return { status: "blocked", reason: "cutover_state_read_failed" } as const;
  }

  const phase = checkOrigin(observed?.phase, identity, "phase");
  const t0 = checkOrigin(observed?.t0, identity, "t0");
  const lock = checkOrigin(observed?.writeLock, identity, "write_lock");
  const rehearsal = checkOrigin(observed?.rehearsal, identity, "rehearsal_measurement");
  const timestamp = "origin" in t0 && typeof t0.origin.content === "string" ? Date.parse(t0.origin.content) : NaN;
  const rtoMs = "origin" in rehearsal ? measuredRto(rehearsal.origin.content) : undefined;

  return {
    status: "observed",
    phase: "origin" in phase && (phase.origin.content !== expectedPhase ||
      (phase.origin.content !== "BEFORE_OPEN" && phase.origin.content !== "AFTER_OPEN"))
      ? { reason: "phase_mismatch" } as const : phase,
    importBatchId: "origin" in phase ? observed?.phase?.importBatchId : undefined,
    t0: "origin" in t0 && (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== t0.origin.content)
      ? { reason: "t0_invalid" } as const : t0,
    lock: "origin" in lock && lock.origin.content.held !== true
      ? { reason: "write_lock_not_held" } as const : lock,
    rehearsal: "origin" in rehearsal && rtoMs === undefined
      ? { reason: "rehearsal_measurement_invalid" } as const : rehearsal,
    rtoMs,
  } as const;
}

type CutoverEvidence = Awaited<ReturnType<typeof readEvidence>>;

function returnRequirements(evidence: CutoverEvidence): StateBlock | ReturnRequirements {
  if (evidence.status === "blocked") return evidence;
  const { phase, t0, lock, importBatchId } = evidence;
  if ("reason" in phase) return { status: "blocked", reason: phase.reason };
  if ("reason" in t0) return { status: "blocked", reason: t0.reason };
  if ("reason" in lock) return { status: "blocked", reason: lock.reason };
  return {
    status: "ready",
    state: {
      phase: { ...phase.origin, ...(importBatchId && { importBatchId }) },
      t0: t0.origin,
      writeLock: lock.origin,
    },
  };
}

function measuredState(evidence: CutoverEvidence): StateBlock | MeasuredState {
  if (evidence.status === "blocked") return evidence;
  const requirements = returnRequirements(evidence);
  if (requirements.status === "blocked") return requirements;
  if ("reason" in evidence.rehearsal) return { status: "blocked", reason: evidence.rehearsal.reason };
  if (evidence.rtoMs === undefined) return { status: "blocked", reason: "rehearsal_measurement_invalid" };
  return {
    status: "measured",
    state: { ...requirements.state, rehearsal: evidence.rehearsal.origin },
    rtoMs: evidence.rtoMs,
  };
}

/** O chamador mantém a unidade e a trava dos escritores até o fim dos efeitos do retorno. */
export async function readReturnRequirements<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverStateInput<UnitOfWork>,
): Promise<StateBlock | ReturnRequirements> {
  return returnRequirements(await readEvidence(source, input));
}

export async function readCutoverState<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverStateInput<UnitOfWork>,
): Promise<StateBlock | MeasuredState> {
  return measuredState(await readEvidence(source, input));
}

/** O ensaio avalia todos os portões e conserva a ausência de trava como impedimento. */
export async function runCutoverDryRun<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverDryRunInput<UnitOfWork>,
): Promise<(StateBlock | MeasuredState) & { readonly report: CutoverGateReport }> {
  const request = { stage: input.stage };
  const evidence = await readEvidence(source, input);
  if (evidence.status === "blocked") {
    const report = validateCutoverReadiness(request);
    return { ...evidence, report: { ...report, blockers: [evidence.reason, ...report.blockers] } };
  }

  const { importBatchId: batchId } = evidence;
  const readOrigins: ReadCutoverOrigins = async () => ({
    identity: input.identity,
    rehearsalTimings: "origin" in evidence.rehearsal ? evidence.rehearsal.origin : undefined,
    combinedReconciliation: batchId && source.readCombinedReconciliation
      ? await source.readCombinedReconciliation(input.unitOfWork, input.tenantId, input.identity, batchId)
      : undefined,
  });
  const report = await createCutoverReadinessVerifier(readOrigins)(request);
  const result = measuredState(evidence);
  if (result.status === "measured") return { ...result, report };
  const blockers = [evidence.phase, evidence.t0, evidence.lock, evidence.rehearsal]
    .flatMap(item => "reason" in item ? [item.reason] : []);
  return {
    ...result,
    report: { ...report, status: "blocked", blockers: [...blockers, ...report.blockers],
      ...(report.summary && { summary: { ...report.summary, status: "blocked" } }) },
  };
}
