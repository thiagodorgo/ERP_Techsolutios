import { env } from "../../../config/env.js";
import { createPrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { PendingVehicleRegistryProvider } from "./external-lookup.provider.js";
import { ExternalLookupService } from "./external-lookup.service.js";
import { ExternalVehicleLookupService } from "./external-vehicle-lookup.service.js";
import { ExternalLookupError } from "./external-lookup.types.js";

let defaultPromise: Promise<ExternalLookupService> | undefined;
export async function createDefaultExternalLookupService(): Promise<ExternalLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultPromise ??= (async () => {
    const [{ prisma }, { RlsUserAccessScopeRepository }, repository] = await Promise.all([
      import("../../../database/prisma.js"),
      import("../../core-saas/repositories/user-access-scope.repository.js"),
      createPrismaExternalLookupRepository(),
    ]);
    // DEPENDÊNCIA B-LEG-M08-10A (E-M08-10-ligada): o adaptador compartilhado do B-LEG-M01-13 ainda
    // não está na main (medido em 52d8b6e8: git grep 'M01-13' origin/main -- src tests sem saída).
    // Quando entregue, ele substitui o PendingVehicleRegistryProvider AQUI, na mesma porta e chave
    // da consulta de placa. Até lá o runtime falha fechado; sem contrato aprovado não se inventa protocolo.
    return new ExternalLookupService(repository, new PendingVehicleRegistryProvider(), new RlsUserAccessScopeRepository(prisma));
  })();
  return defaultPromise;
}
let defaultVehiclePromise: Promise<ExternalVehicleLookupService> | undefined;
export async function createDefaultExternalVehicleLookupService(): Promise<ExternalVehicleLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultVehiclePromise ??= (async () => {
    const [{ prisma }, { RlsUserAccessScopeRepository }, repository] = await Promise.all([
      import("../../../database/prisma.js"),
      import("../../core-saas/repositories/user-access-scope.repository.js"),
      createPrismaExternalLookupRepository(),
    ]);
    return new ExternalVehicleLookupService(repository, new PendingVehicleRegistryProvider(), new RlsUserAccessScopeRepository(prisma));
  })();
  return defaultVehiclePromise;
}

export function resetExternalLookupRuntimeForTests(): void { defaultPromise = undefined; defaultVehiclePromise = undefined; }
