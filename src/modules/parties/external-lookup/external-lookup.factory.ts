import { env } from "../../../config/env.js";
import { createPrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { PendingVehicleRegistryProvider } from "./external-lookup.provider.js";
import { ExternalLookupService } from "./external-lookup.service.js";
import { ExternalVehicleLookupService } from "./external-vehicle-lookup.service.js";
import { ExternalLookupError } from "./external-lookup.types.js";

let sharedPromise: Promise<{ repository: Awaited<ReturnType<typeof createPrismaExternalLookupRepository>>; provider: PendingVehicleRegistryProvider; scopes: Awaited<ReturnType<typeof createScopes>> }> | undefined;
async function createScopes() {
  const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new RlsUserAccessScopeRepository(prisma);
}
function sharedRuntime() {
  sharedPromise ??= (async () => ({
    repository: await createPrismaExternalLookupRepository(),
    provider: new PendingVehicleRegistryProvider(),
    scopes: await createScopes(),
  }))();
  return sharedPromise;
}
let defaultPromise: Promise<ExternalLookupService> | undefined;
export async function createDefaultExternalLookupService(): Promise<ExternalLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultPromise ??= sharedRuntime().then(({ repository, provider, scopes }) => new ExternalLookupService(repository, provider, scopes));
  return defaultPromise;
}
let defaultVehiclePromise: Promise<ExternalVehicleLookupService> | undefined;
export async function createDefaultExternalVehicleLookupService(): Promise<ExternalVehicleLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultVehiclePromise ??= sharedRuntime().then(({ repository, provider, scopes }) => new ExternalVehicleLookupService(repository, provider, scopes));
  return defaultVehiclePromise;
}

export function resetExternalLookupRuntimeForTests(): void { sharedPromise = undefined; defaultPromise = undefined; defaultVehiclePromise = undefined; }
