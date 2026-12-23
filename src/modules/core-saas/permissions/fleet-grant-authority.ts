import { CoreSaasError, type UserPermissionGrantEffect } from "../types/core-saas.types.js";
import { FLEET_SCREEN_PERMISSION_KEYS } from "./legacy-access.catalog.js";

// B-DEPLOY-ACESSOS-INICIAIS F2a — Frota e localização só abrem com a liberação do Admin da Plataforma. O administrador
// da organização pode fechar (negar ou revogar), nunca abrir nem reabrir. A trava é chamada onde se grava, nos dois
// serviços, para valer também para quem não passa pela rota de usuários.

/** Telas de localização de pessoas e veículos: seguem a mesma autoridade das telas da Frota. */
export const LOCATION_SCREEN_KEYS = ["screen:telemetry.rastreamento", "screen:telemetry.quilometragem"] as const;

const PLATFORM_ONLY = [...FLEET_SCREEN_PERMISSION_KEYS, ...LOCATION_SCREEN_KEYS];

/** As telas que só o Admin da Plataforma libera: as da Frota e as de localização. */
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
