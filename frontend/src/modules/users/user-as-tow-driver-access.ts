import { useEffect, useState } from "react";

import { canAccessExitQueue } from "../../layouts/appSidebarNav";
import { ApiError, type ApiReadOptions } from "../../services/api/client";
import { getNavigationMenu } from "../navigation/navigation.service";
import type { UsersApiContext } from "./users.types";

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
  "GET /suppliers": { required: true, anyOfModules: [], allPermissions: ["suppliers:read"], anyOfLegacyScreens: ["screen:reports.financialTitles", "screen:registry.suppliers"] },
  "GET /yards": { required: true, anyOfModules: ["patios"], allPermissions: ["yard:read"], anyOfLegacyScreens: ["screen:patios.yards", "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes"] },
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

export async function readTowDriverPatiosModule(context: UsersApiContext, options: ApiReadOptions): Promise<boolean> {
  const menu = await getNavigationMenu(undefined, { ...context, ...options });
  // A entrada Pátios no menu do servidor exige patios e yard:read.
  return (menu.data ?? menu.items ?? []).some((item) => item.id === "patios.yards");
}

type TowDriverRead<T> =
  | { status: "loading" | "denied" | "unavailable" }
  | { status: "ready"; data: T };

export function useTowDriverRead<T>(
  context: UsersApiContext,
  enabled: boolean,
  read: (context: UsersApiContext, options: ApiReadOptions) => Promise<T>,
): TowDriverRead<T> & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ context: UsersApiContext; attempt: number; result: TowDriverRead<T> }>();

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const options: ApiReadOptions = { signal: controller.signal, expectedStatus: 200, suppressScreenRefusal: true };
    const complete = (result: TowDriverRead<T>) => {
      if (!controller.signal.aborted) setLoaded({ context, attempt, result });
    };
    void read(context, options).then(
      (data) => complete({ status: "ready", data }),
      (error: unknown) => complete({ status: error instanceof ApiError && error.status === 403 ? "denied" : "unavailable" }),
    );
    return () => controller.abort();
  }, [attempt, context, enabled, read]);

  const result = enabled && loaded?.context === context && loaded.attempt === attempt
    ? loaded.result
    : { status: "loading" } as const;
  return { ...result, retry: () => setAttempt((value) => value + 1) };
}
