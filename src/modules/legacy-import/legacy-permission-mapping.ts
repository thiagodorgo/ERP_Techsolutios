import type { LegacyUserRow } from "./legacy-user-reconciliation.js";

export function isLegacyAuthorityUser(row: LegacyUserRow): boolean {
  const authorityId = typeof row.us_autoridade === "string" ? row.us_autoridade.trim() : row.us_autoridade;
  return authorityId != null && authorityId !== "" && authorityId !== 0 && authorityId !== "0";
}
