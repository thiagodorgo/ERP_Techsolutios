/** Computes the planned window from measured phase durations and acceptance time, in milliseconds. */
export function computeCutoverWindow(phaseDurationsMs: readonly number[], testsAndAcceptanceMs: number): number {
  if (phaseDurationsMs.length === 0 || !isDuration(testsAndAcceptanceMs) || !phaseDurationsMs.every(isDuration)) {
    throw new Error("legacy_cutover_invalid_duration");
  }

  const maxPhaseMs = phaseDurationsMs.reduce((largest, current) => Math.max(largest, current), 0);
  // Keep the intermediate 1.5 product within the range where half-milliseconds are exact.
  if (maxPhaseMs > Math.floor(Number.MAX_SAFE_INTEGER / 3)) {
    throw new Error("legacy_cutover_duration_overflow");
  }
  const windowMs = Math.ceil(maxPhaseMs * 1.5) + testsAndAcceptanceMs;
  if (!Number.isSafeInteger(windowMs)) throw new Error("legacy_cutover_duration_overflow");
  return windowMs;
}

function isDuration(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
