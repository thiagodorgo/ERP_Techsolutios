import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";

export function canonicalObligationLockKey(tenantId: string, obligationKey: string): string {
  return `legacy_obligation:${tenantId}:${obligationKey}`;
}

export function lockCanonicalObligation(
  tx: Parameters<typeof acquireNamedLockExclusive>[0],
  tenantId: string,
  obligationKey: string,
): Promise<void> {
  return acquireNamedLockExclusive(tx, canonicalObligationLockKey(tenantId, obligationKey));
}

export function isCanonicalObligationKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key === key.trim() && !key.startsWith("stripe05b:");
}
