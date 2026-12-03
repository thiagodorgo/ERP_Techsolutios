import { env } from "../../../config/env.js";
import { createPrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { PendingVehicleRegistryProvider } from "./external-lookup.provider.js";
import { ExternalLookupService } from "./external-lookup.service.js";
import { ExternalLookupError } from "./external-lookup.types.js";

let defaultPromise: Promise<ExternalLookupService> | undefined;
export async function createDefaultExternalLookupService(): Promise<ExternalLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultPromise ??= createPrismaExternalLookupRepository().then((repository) => new ExternalLookupService(repository, new PendingVehicleRegistryProvider()));
  return defaultPromise;
}
export function resetExternalLookupRuntimeForTests(): void { defaultPromise = undefined; }
