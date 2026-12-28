export type ClaimInput = {
  estimatedKm?: number;
  estimatedMinutes?: number;
};

/** Validate optional client estimates; identity and location must come from trusted server sources. */
export function parseClaimInput(body: unknown): ClaimInput {
  if (body === undefined) return {};
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new TypeError("claim body must be an object");
  }

  const input = body as Record<string, unknown>;
  const result: ClaimInput = {};
  for (const field of ["estimatedKm", "estimatedMinutes"] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`${field} must be a finite non-negative number`);
    }
    result[field] = value;
  }
  return result;
}
