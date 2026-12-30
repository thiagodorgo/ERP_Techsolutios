import type { Request } from "express";

import { env } from "../../config/env.js";
import { VehicleConnectError, type VehicleConnectScope } from "../impound-payments/vehicle-connect.service.js";
import { PayoutError } from "../payouts/payout.types.js";
import { createPlatformVehicleConnectService } from "./platform-vehicle-connect.service.js";

export type PlatformVehicleConnectService = ReturnType<typeof createPlatformVehicleConnectService>;

let service: Promise<PlatformVehicleConnectService> | undefined;

export function createDefaultPlatformVehicleConnectService(): Promise<PlatformVehicleConnectService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new PayoutError(503, "persistence_unavailable", "Configuração exige persistência no banco.");
  }
  service ??= Promise.all([
    import("../../database/prisma.js"),
    import("../impound-payments/vehicle-connect.prisma.js"),
  ]).then(([{ prisma }, { createVehicleConnectBindingStore }]) =>
    createPlatformVehicleConnectService({
      bindings: createVehicleConnectBindingStore(prisma),
      credentialMetadata: async () => null,
      isReleased: () => false,
    }),
  );
  return service;
}

export function readVehicleConnectScope(request: Request, tenantId: string): VehicleConnectScope {
  const environment = request.params.environment;
  if (environment !== "test" && environment !== "live") {
    throw new PayoutError(400, "vehicle_connect_invalid_environment", "Ambiente inválido.");
  }
  return { tenantId: tenantId.toLowerCase(), environment };
}

export async function mapVehicleConnectChangeError<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof VehicleConnectError) {
      throw new PayoutError(409, error.code, "O vínculo mudou ou não pôde ser confirmado.");
    }
    throw error;
  }
}
