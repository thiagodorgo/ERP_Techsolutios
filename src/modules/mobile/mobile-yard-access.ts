import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

export type MobileYardAccess = {
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly yards: readonly { readonly id: string; readonly name: string }[];
};

export type MobileYardActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly permissions: readonly string[];
};

export type MobileYardContextReader = (actor: MobileYardActor) => Promise<{
  readonly scope: EffectiveUserAccessScope;
  readonly yards: readonly { readonly id: string; readonly name: string; readonly tenantId: string }[];
}>;

export function disabledMobileYardAccess(reason = "profile_without_yard_operation"): MobileYardAccess {
  return { enabled: false, reason, yards: [] };
}

// O canal identifica a operação de recepção; cada ação mantém a sua própria permissão.
// Nenhum papel ou id de pátio enviado pelo cliente participa desta decisão.
export function hasMobileYardPermissions(permissions: readonly string[]): boolean {
  return permissions.includes("impound:read") && permissions.includes("impound:receive");
}

export async function resolveMobileYardAccess(
  actor: MobileYardActor,
  modules: readonly string[],
  readContext: MobileYardContextReader,
): Promise<MobileYardAccess> {
  if (!hasMobileYardPermissions(actor.permissions)) return disabledMobileYardAccess();
  if (!normalizeModuleKeys(modules).includes("patios")) return disabledMobileYardAccess("module_not_enabled");
  const { scope, yards: rows } = await readContext(actor);
  const yards = rows
    .filter((yard) => yard.tenantId === actor.tenantId && canAccessRequiredYard(scope, yard.id))
    .map(({ id, name }) => ({ id, name }));
  return yards.length > 0
    ? { enabled: true, reason: null, yards }
    : disabledMobileYardAccess("yard_not_linked");
}
