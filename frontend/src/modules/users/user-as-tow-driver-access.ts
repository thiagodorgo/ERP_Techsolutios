import { canAccessExitQueue } from "../../layouts/appSidebarNav";

type TowDriverRequestAccess = {
  readonly required: boolean;
  readonly anyOfModules: readonly string[];
  readonly allPermissions: readonly string[];
  readonly anyOfLegacyScreens: readonly string[];
};

// Espelha route-modules.ts, os handlers das rotas e screensForOperation do servidor.
export const USER_AS_TOW_DRIVER_REQUESTS = {
  "GET /me": { required: true, anyOfModules: [], allPermissions: [], anyOfLegacyScreens: [] },
  "GET /navigation/menu": { required: true, anyOfModules: [], allPermissions: [], anyOfLegacyScreens: [] },
  "GET /suppliers": { required: true, anyOfModules: [], allPermissions: ["suppliers:read"], anyOfLegacyScreens: ["screen:registry.suppliers"] },
  "GET /yards": { required: true, anyOfModules: ["patios"], allPermissions: ["yard:read"], anyOfLegacyScreens: ["screen:patios.yards"] },
  "GET /provider-vehicles": { required: false, anyOfModules: ["patios"], allPermissions: ["provider_vehicles:read"], anyOfLegacyScreens: ["screen:registry.providerVehicles", "screen:patios.yardDetail", "screen:patios.processDetail"] },
  "POST /tow-drivers/from-user": { required: true, anyOfModules: ["patios"], allPermissions: ["tow_drivers:create"], anyOfLegacyScreens: ["screen:registry.guincheiros"] },
} satisfies Record<string, TowDriverRequestAccess>;

export function hasTowDriverRequestPermissions(
  request: TowDriverRequestAccess,
  permissions: readonly string[],
  backendRoles: readonly string[] | undefined,
): boolean {
  return request.anyOfLegacyScreens.length
    ? canAccessExitQueue(permissions, backendRoles, request.allPermissions, request.anyOfLegacyScreens)
    : request.allPermissions.every((permission) => permissions.includes(permission));
}

export function hasTowDriverRequestModule(request: TowDriverRequestAccess, enabledModules: readonly string[]): boolean {
  return !request.anyOfModules.length || request.anyOfModules.some((module) => enabledModules.includes(module));
}
