import { computeCutoverWindow, createCutoverReadinessVerifier, validateCutoverReadiness } from "./cutover-gates.js";
import { isCutoverStage, type BoundCutoverOrigin, type CutoverGateReport, type CutoverIdentity } from "./cutover-origins.js";
import type {
  CutoverDryRunInput,
  CutoverDryRunOriginsPort,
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

function matchesIdentity(received: CutoverIdentity | undefined, expected: CutoverIdentity): boolean {
  return received != null && identityKeys.every((key) => typeof expected[key] === "string" && received[key] === expected[key]);
}

type EvidenceName = "phase" | "t0" | "write_lock" | "rehearsal_measurement";
type EvidenceBlocker = `${EvidenceName}_${"missing" | "identity_mismatch"}`;
type StateBlocker = EvidenceBlocker | "cutover_state_read_failed" | "phase_mismatch"
  | "t0_invalid" | "write_lock_not_held" | "rehearsal_measurement_invalid"
  | "cutover_origins_identity_mismatch" | "origin_read_failed" | "rehearsal_measurement_execution_mismatch"
  | "financial_gate_blocked";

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
  if (!matchesIdentity(origin.identity, expected)) {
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

/** Parecer do portão financeiro. No produto, quem o calcula é `createFinancialReadiness`. */
export type FinancialReadinessPort<UnitOfWork> = (
  scope: Pick<CutoverDryRunInput<UnitOfWork>, "tenantId" | "identity" | "unitOfWork">,
) => Promise<unknown>;

/** Falha fechado: fonte ausente, erro, forma desconhecida ou qualquer pendência contam como bloqueio. */
export async function financialReady<UnitOfWork>(
  read: FinancialReadinessPort<UnitOfWork> | undefined,
  { tenantId, identity, unitOfWork }: Pick<CutoverDryRunInput<UnitOfWork>, "tenantId" | "identity" | "unitOfWork">,
): Promise<boolean> {
  if (!read) return false;
  try {
    const result = await read({ tenantId, identity: { ...identity }, unitOfWork });
    return typeof result === "object" && result !== null &&
      "overall" in result && result.overall === "ready" &&
      "blockers" in result && Array.isArray(result.blockers) && result.blockers.length === 0;
  } catch {
    return false;
  }
}

/** O ensaio avalia todos os portões e conserva a ausência de trava como impedimento. */
export async function runCutoverDryRun<UnitOfWork>(
  source: CutoverStatePort<UnitOfWork>,
  input: CutoverDryRunInput<UnitOfWork>,
  originSource?: CutoverDryRunOriginsPort<UnitOfWork>,
  readFinancial?: FinancialReadinessPort<UnitOfWork>,
): Promise<(StateBlock | MeasuredState) & { readonly report: CutoverGateReport }> {
  const request = { stage: input.stage };
  const evidence = await readEvidence(source, input);
  if (evidence.status === "blocked") {
    const report = validateCutoverReadiness(request);
    return { ...evidence, report: { ...report, blockers: [evidence.reason, ...report.blockers] } };
  }
  if (!isCutoverStage(input.stage)) return { ...measuredState(evidence), report: validateCutoverReadiness(request) };

  const { importBatchId: batchId } = evidence;
  const canReadUnderLock = returnRequirements(evidence).status === "ready";
  const originBlockers: StateBlocker[] = [];
  let origins: Awaited<ReturnType<CutoverDryRunOriginsPort<UnitOfWork>["readOrigins"]>> | undefined;
  if (originSource && canReadUnderLock) {
    try {
      const observed = await originSource.readOrigins(input.unitOfWork, input.tenantId, input.identity, input.stage);
      if (observed && !matchesIdentity(observed.identity, input.identity)) {
        originBlockers.push("cutover_origins_identity_mismatch");
      } else {
        origins = observed;
      }
    } catch {
      originBlockers.push("origin_read_failed");
    }
  }
  if (origins?.acceptanceRehearsal && "origin" in evidence.rehearsal &&
      origins.acceptanceRehearsal.content.second_rehearsal.execution_ref !== evidence.rehearsal.origin.content.execution_ref) {
    originBlockers.push("rehearsal_measurement_execution_mismatch");
  }
  if (input.stage === "opening" && !(canReadUnderLock && await financialReady(readFinancial, input))) {
    originBlockers.push("financial_gate_blocked");
  }
  const readOrigins = async () => ({
    ...origins,
    identity: input.identity,
    rehearsalTimings: "origin" in evidence.rehearsal ? evidence.rehearsal.origin : undefined,
    combinedReconciliation: canReadUnderLock && batchId && source.readCombinedReconciliation
      ? await source.readCombinedReconciliation(input.unitOfWork, input.tenantId, input.identity, batchId)
      : undefined,
  });
  const report = await createCutoverReadinessVerifier(readOrigins)(request);
  const result = measuredState(evidence);
  if (result.status === "measured" && !originBlockers.length) return { ...result, report };
  const blockers = [evidence.phase, evidence.t0, evidence.lock, evidence.rehearsal]
    .flatMap(item => "reason" in item ? [item.reason] : []);
  return {
    ...(originBlockers.length ? { status: "blocked" as const, reason: originBlockers[0]! } : result),
    report: { ...report, status: "blocked", blockers: [...originBlockers, ...blockers, ...report.blockers],
      ...(report.summary && { summary: { ...report.summary, status: "blocked" } }) },
  };
}
