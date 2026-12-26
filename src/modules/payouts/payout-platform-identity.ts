import { isPlatformRole, normalizeRole } from "../core-saas/permissions/catalog.js";

export function isPayoutPlatformIdentity(roles: readonly string[]): boolean {
  return roles.some((role) => isPlatformRole(normalizeRole(role)));
}
