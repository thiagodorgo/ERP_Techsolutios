import type { EffectiveUserAccessScope, UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { JurisdictionProfile } from "./jurisdiction.types.js";

export function reachesProfile(
  reach: EffectiveUserAccessScope,
  profile: Pick<JurisdictionProfile, "appliesToAllYards" | "yardIds">,
): boolean {
  return reach.organizationWide ||
    (reach.yardIds.size > 0 && (profile.appliesToAllYards || profile.yardIds.some((yard) => reach.yardIds.has(yard))));
}

// O runtime em memória declara o alcance de organização porque não persiste concessões.
export const memoryOrganizationScopeReader: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};
