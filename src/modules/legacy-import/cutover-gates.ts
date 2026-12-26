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

export type RehearsalComparison = {
  readonly consistent: boolean;
  readonly differences: readonly string[];
};

/** Compare sanitized aggregate measurements without treating missing data as equal. */
export function compareIntegralRehearsals(first: unknown, second: unknown): RehearsalComparison {
  const fields = ["snapshot_sha256", "contract_version", "transformer_version", "counts", "totals", "rejections"] as const;
  const a = isRecord(first) ? first : {};
  const b = isRecord(second) ? second : {};
  const differences = fields.filter((field) => {
    if (field === "snapshot_sha256") {
      return typeof a[field] !== "string" || !/^[a-f0-9]{64}$/.test(a[field]) || a[field] !== b[field];
    }
    if (field === "contract_version" || field === "transformer_version") {
      return typeof a[field] !== "string" || a[field].length === 0 || a[field] !== b[field];
    }
    return !isAggregate(a[field]) || !isAggregate(b[field]) || aggregateKey(a[field]) !== aggregateKey(b[field]);
  });
  return { consistent: differences.length === 0, differences };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAggregate(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string" && /^-?(0|[1-9][0-9]*)$/.test(item));
}

function aggregateKey(value: Record<string, string>): string {
  return JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
}

export type PublicCutoverEvidence = Readonly<Record<string, string>>;

/** Accept only individually validated, public aggregate fields. */
export function sanitizeCutoverEvidence(input: unknown): PublicCutoverEvidence {
  if (!isRecord(input)) throw new Error("legacy_cutover_invalid_public_evidence");
  const countFields = new Set(["source_count", "target_count", "held_count", "structure_only_count"]);
  const forbiddenPublicKeys = new Set(["tenant_id", "token", "path", "bucket", "storage_key", "base64"]);
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    const normalizedKey = key.toLowerCase();
    if (forbiddenPublicKeys.has(normalizedKey) || typeof value !== "string") throw new Error("legacy_cutover_invalid_public_evidence");
    if (key === "snapshot_sha256" && /^[a-f0-9]{64}$/.test(value)) result[key] = value;
    else if (countFields.has(key) && /^(0|[1-9][0-9]*)$/.test(value)) result[key] = value;
    else if (key === "status" && (value === "blocked" || value === "ready")) result[key] = value;
    else throw new Error("legacy_cutover_invalid_public_evidence");
  }
  return result;
}
