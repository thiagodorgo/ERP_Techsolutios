import { sanitizeCutoverEvidence, type PublicCutoverEvidence } from "./cutover-gates.js";

export type RehearsalMeasurementInput = {
  readonly execution_ref: string;
  /** Monotonic integer milliseconds, supplied by the caller. */
  readonly now: () => number;
  readonly phases: readonly (() => Promise<unknown>)[];
  /** Values are measured by the caller's probes, never inferred here. */
  readonly probe: () => Promise<unknown>;
};

export type RehearsalMeasurement = {
  readonly execution_ref: string;
  readonly evidence: PublicCutoverEvidence;
};

export async function measureRehearsal(input: RehearsalMeasurementInput): Promise<RehearsalMeasurement> {
  if (typeof input.execution_ref !== "string" || !input.execution_ref.trim() || input.execution_ref !== input.execution_ref.trim() || !input.phases.length) {
    throw new Error("legacy_rehearsal_invalid_input");
  }
  const durations: number[] = [];
  let last = -1;
  const sample = (): number => {
    const value = input.now();
    if (!Number.isSafeInteger(value) || value < 0 || value < last) throw new Error("legacy_rehearsal_invalid_clock");
    last = value;
    return value;
  };
  for (const phase of input.phases) {
    const started = sample();
    await phase();
    const duration = sample() - started;
    durations.push(duration);
  }
  const raw = await input.probe();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("legacy_rehearsal_missing_measurement");
  const measured = sanitizeCutoverEvidence(raw);
  for (const key of ["media_bytes", "peak_disk_bytes", "throughput_per_second", "rejections"] as const) {
    if (!(key in measured)) throw new Error("legacy_rehearsal_missing_measurement");
  }
  if ("phase_durations_ms" in measured || "status" in measured) throw new Error("legacy_rehearsal_invalid_measurement");
  return { execution_ref: input.execution_ref, evidence: sanitizeCutoverEvidence({ ...measured, phase_durations_ms: durations }) };
}
