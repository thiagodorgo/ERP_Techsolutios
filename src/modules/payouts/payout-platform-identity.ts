import { isPlatformRole, normalizeRole } from "../core-saas/permissions/catalog.js";

export function isPayoutPlatformIdentity(roles: readonly string[]): boolean {
  return roles.some((role) => isPlatformRole(normalizeRole(role)));
}

export function rejectPlatformIdentities(
  request: import("express").Request,
  response: import("express").Response,
  next: import("express").NextFunction,
): void {
  if (isPayoutPlatformIdentity(request.tenantContext?.roles ?? []) || isPayoutPlatformIdentity(request.actor?.roles ?? [])) {
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "platform_identity_forbidden" } });
    return;
  }
  next();
}
