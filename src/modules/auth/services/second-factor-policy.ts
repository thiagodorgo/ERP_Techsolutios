export type SecondFactorRequirement = "none" | "verify" | "enroll";
export type SecondFactorMethod = "totp" | "recovery_code" | "enrollment" | "trusted_browser";

const REQUIRED_ROLES = new Set(["platform_admin", "super_admin", "tenant_admin", "manager", "finance"]);
const REQUIRED_GRANTS = new Set([
  "users.manage",
  "charging:settle",
  "charging:reverse_settlement",
  "commissions:approve",
  "financial_period:close",
]);

export function requiresSecondFactorForAccess(input: {
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}): boolean {
  return input.roles.some((role) => REQUIRED_ROLES.has(role))
    || input.permissions.some((permission) => REQUIRED_GRANTS.has(permission));
}

export function resolveSecondFactorRequirement(input: {
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly enrollmentStatus: "active" | "pending" | "revoked" | null;
}): SecondFactorRequirement {
  if (input.enrollmentStatus === "active") return "verify";
  return requiresSecondFactorForAccess(input) ? "enroll" : "none";
}

export const SECOND_FACTOR_REQUIRED_GRANTS = Object.freeze([...REQUIRED_GRANTS]);
