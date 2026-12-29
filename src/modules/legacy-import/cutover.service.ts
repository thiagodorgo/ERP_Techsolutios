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

/** Resolve as evidências na unidade recebida. O chamador mantém a unidade aberta para os efeitos do rollback. */
async function readEvidence<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverStateInput<UnitOfWork>,
): Promise<StateBlock | (ReturnRequirements & Pick<CutoverStateObservation, "rehearsal">)> {
  const { unitOfWork, tenantId, identity, expectedPhase } = input;
  let observed: CutoverStateObservation | undefined;
  try {
    observed = await source.readUnderLock(unitOfWork, tenantId);
  } catch {
    return { status: "blocked", reason: "cutover_state_read_failed" };
  }

  const phase = checkOrigin(observed?.phase, identity, "phase");
  if ("reason" in phase) return phase;
  const observedPhase = phase.origin.content;
  if ((observedPhase !== "BEFORE_OPEN" && observedPhase !== "AFTER_OPEN") || observedPhase !== expectedPhase) {
    return { status: "blocked", reason: "phase_mismatch" };
  }

  const t0 = checkOrigin(observed?.t0, identity, "t0");
  if ("reason" in t0) return t0;
  const instant = t0.origin.content;
  const timestamp = typeof instant === "string" ? Date.parse(instant) : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== instant) {
    return { status: "blocked", reason: "t0_invalid" };
  }

  const writeLock = checkOrigin(observed?.writeLock, identity, "write_lock");
  if ("reason" in writeLock) return writeLock;
  if (writeLock.origin.content.held !== true) return { status: "blocked", reason: "write_lock_not_held" };

  return {
    status: "ready",
    state: {
      phase: { ...phase.origin, ...(observed?.phase?.importBatchId && { importBatchId: observed.phase.importBatchId }) },
      t0: t0.origin,
      writeLock: writeLock.origin,
    },
    rehearsal: observed?.rehearsal,
  };
}

/** Somente evidências de retorno. A abertura continua exigindo o ensaio medido. */
export async function readReturnRequirements<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverStateInput<UnitOfWork>,
): Promise<StateBlock | ReturnRequirements> {
  const result = await readEvidence(source, input);
  if (result.status === "blocked") return result;
  return { status: "ready", state: result.state };
}

export async function readCutoverState<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverStateInput<UnitOfWork>,
): Promise<StateBlock | MeasuredState> {
  const result = await readEvidence(source, input);
  if (result.status === "blocked") return result;
  const rehearsal = checkOrigin(result.rehearsal, input.identity, "rehearsal_measurement");
  if ("reason" in rehearsal) return rehearsal;
  const rtoMs = measuredRto(rehearsal.origin.content);
  if (rtoMs === undefined) return { status: "blocked", reason: "rehearsal_measurement_invalid" };

  return {
    status: "measured",
    state: { ...result.state, rehearsal: rehearsal.origin },
    rtoMs,
  };
}

/** O ensaio encaminha a medição aos portões existentes. A etapa de prontidão não define a fase nem o T0. */
export async function runCutoverDryRun<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverDryRunInput<UnitOfWork>,
): Promise<(StateBlock | MeasuredState) & { readonly report: CutoverGateReport }> {
  const request = { stage: input.stage };
  const result = await readCutoverState(source, input);
  if (result.status === "blocked") {
    const report = validateCutoverReadiness(request);
    return { ...result, report: { ...report, blockers: [result.reason, ...report.blockers] } };
  }

  const batchId = result.state.phase.importBatchId;
  const readOrigins: ReadCutoverOrigins = async () => ({
    identity: input.identity,
    rehearsalTimings: result.state.rehearsal,
    combinedReconciliation: batchId && source.readCombinedReconciliation
      ? await source.readCombinedReconciliation(input.unitOfWork, input.tenantId, input.identity, batchId)
      : undefined,
  });
  return { ...result, report: await createCutoverReadinessVerifier(readOrigins)(request) };
}
