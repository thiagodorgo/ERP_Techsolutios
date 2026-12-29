import { env, vehicleRegistryReady, type VehicleRegistryEnvShape } from "../../../config/env.js";
import type { UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import { createPrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { HttpVehicleRegistryProvider } from "./external-lookup.http-provider.js";
import { PendingVehicleRegistryProvider } from "./external-lookup.provider.js";
import { ExternalLookupService } from "./external-lookup.service.js";
import { ExternalVehicleLookupService } from "./external-vehicle-lookup.service.js";
import { ExternalLookupError } from "./external-lookup.types.js";
import type { ExtendedExternalLookupRepository } from "./external-vehicle-lookup.types.js";
import type { VehicleRegistryProvider } from "./external-lookup.types.js";

/**
 * R2-2 (EM-FECHA-PATIO-R2-2112, plano :1604-1612): HTTP só com a flag VERDADEIRA e a configuração
 * COMPLETA. Flag ausente ou falsa — mesmo com todos os parâmetros presentes — mantém o provedor
 * pendente (503 provider_unavailable antes de reservar cota, zero requisição externa). Custo
 * ausente nunca vira zero: sem os dois custos decimais válidos a combinação não está pronta.
 * A credencial chega só por configuração de ambiente/cofre; nada daqui ecoa valor.
 */
export function selectVehicleRegistryProvider(env: VehicleRegistryEnvShape): VehicleRegistryProvider {
  const ready = vehicleRegistryReady(env);
  return env.VEHICLE_REGISTRY_ENABLED && ready
    ? new HttpVehicleRegistryProvider({
      baseUrl: env.VEHICLE_REGISTRY_BASE_URL,
      accountId: env.VEHICLE_REGISTRY_ACCOUNT_ID,
      username: env.VEHICLE_REGISTRY_USERNAME,
      password: env.VEHICLE_REGISTRY_PASSWORD,
      ownerUnitCost: env.VEHICLE_REGISTRY_OWNER_UNIT_COST,
      vehicleUnitCost: env.VEHICLE_REGISTRY_VEHICLE_UNIT_COST,
      timeoutMs: env.VEHICLE_REGISTRY_TIMEOUT_MS,
    })
    : new PendingVehicleRegistryProvider();
}

let sharedPromise: Promise<ReturnType<typeof buildExternalLookupServices>> | undefined;

async function createScopes() {
  const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new RlsUserAccessScopeRepository(prisma);
}

function buildExternalLookupServices(
  repository: ExtendedExternalLookupRepository,
  provider: VehicleRegistryProvider,
  scopes: UserAccessScopeReader,
) {
  return {
    owner: new ExternalLookupService(repository, provider, scopes),
    vehicle: new ExternalVehicleLookupService(repository, provider, scopes),
  };
}

function sharedRuntime() {
  sharedPromise ??= (async () => {
    const repository = await createPrismaExternalLookupRepository();
    const provider = selectVehicleRegistryProvider(env);
    const scopes = await createScopes();
    return buildExternalLookupServices(repository, provider, scopes);
  })();
  return sharedPromise;
}

export async function createDefaultExternalLookupService(): Promise<ExternalLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  return (await sharedRuntime()).owner;
}

export async function createDefaultExternalVehicleLookupService(): Promise<ExternalVehicleLookupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
  return (await sharedRuntime()).vehicle;
}

export function resetExternalLookupRuntimeForTests(): void {
  sharedPromise = undefined;
}
