import { CoreSaasError, type UserPermissionGrantEffect } from "../types/core-saas.types.js";
import { FLEET_SCREEN_PERMISSION_KEYS, LOCATION_SCREEN_KEYS } from "./legacy-access.catalog.js";

// B-DEPLOY-ACESSOS-INICIAIS F2a — esta trava governa a concessão NOMINAL, não o padrão de perfil.
// D-DONO-0101-FROTA-TABELA-APROVADA: o padrão aprovado é aplicado por fleet-profile-policy, sem regravar ou revogar
// as concessões existentes. A autoridade sobre a escrita nominal continua a mesma nos dois serviços.

export { LOCATION_SCREEN_KEYS };

const PLATFORM_ONLY = [...FLEET_SCREEN_PERMISSION_KEYS, ...LOCATION_SCREEN_KEYS];

/** Telas cuja concessão nominal especial pertence à plataforma; não impede o padrão aprovado de perfil. */
export const PLATFORM_ONLY_SCREEN_KEYS: readonly string[] = PLATFORM_ONLY;

const fleetScreens: ReadonlySet<string> = new Set<string>(PLATFORM_ONLY);

/** Recusa a liberação dada pela organização. Recebe a permissão já normalizada (sem espaço em volta). */
export function assertTenantMayGrant(permission: string, effect: UserPermissionGrantEffect): void {
  if (effect === "allow" && fleetScreens.has(permission)) throw fleetGrantPlatformOnly();
}

function fleetGrantPlatformOnly(): CoreSaasError {
  return new CoreSaasError(
    403,
    "FORBIDDEN",
    "fleet_grant_platform_only",
    "A Frota é liberada pelo Admin da Plataforma.",
  );
}
