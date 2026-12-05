import { env } from "../../../config/env.js";
import type { UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { PrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { createPrismaExternalLookupRepository } from "./external-lookup-prisma.repository.js";
import { PendingVehicleRegistryProvider } from "./external-lookup.provider.js";
import { ExternalLookupService } from "./external-lookup.service.js";
import type { VehicleRegistryProvider } from "./external-lookup.types.js";
import { ExternalLookupError } from "./external-lookup.types.js";
import { ExternalVehicleLookupService } from "./external-vehicle-lookup.service.js";

/**
 * B-LEG-M01-13a1 §3.1 — UM objeto provedor e UM repositório servem aos DOIS serviços: uma integração,
 * uma credencial e uma cota diária compartilhada entre a consulta de proprietário e a de veículo (A1.2).
 * Duas fábricas separadas criariam dois provedores e duas conexões para o mesmo provedor externo.
 */
type ExternalLookupRuntime = {
  readonly repository: PrismaExternalLookupRepository;
  readonly provider: VehicleRegistryProvider;
  readonly accessScopes: UserAccessScopeReader;
};

let defaultPromise: Promise<ExternalLookupRuntime> | undefined;

async function resolveRuntime(): Promise<ExternalLookupRuntime> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "persistence_unavailable", "External lookup requires persistent storage.");
  defaultPromise ??= (async () => {
    const [{ prisma }, { RlsUserAccessScopeRepository }, repository] = await Promise.all([
      import("../../../database/prisma.js"),
      import("../../core-saas/repositories/user-access-scope.repository.js"),
      createPrismaExternalLookupRepository(),
    ]);
    // DEPENDÊNCIA B-LEG-M08-10A (E-M08-10-ligada): o adaptador compartilhado do B-LEG-M01-13 ainda
    // não está na main (medido em 52d8b6e8: git grep 'M01-13' origin/main -- src tests sem saída).
    // Quando entregue (fatia 13a2), ele substitui o PendingVehicleRegistryProvider AQUI, na mesma porta
    // e chave da consulta de placa, e passa a servir as DUAS operações. Até lá o runtime falha fechado;
    // sem contrato aprovado não se inventa protocolo — e a rota de veículo responde 503 ANTES de gastar.
    return { repository, provider: new PendingVehicleRegistryProvider(), accessScopes: new RlsUserAccessScopeRepository(prisma) };
  })();
  return defaultPromise;
}

export async function createDefaultExternalLookupService(): Promise<ExternalLookupService> {
  const runtime = await resolveRuntime();
  return new ExternalLookupService(runtime.repository, runtime.provider, runtime.accessScopes);
}

/** B-LEG-M01-13a1 — o serviço de veículo recebe o MESMO repositório e o MESMO provedor da irmã (§3.1). */
export async function createDefaultExternalVehicleLookupService(): Promise<ExternalVehicleLookupService> {
  const runtime = await resolveRuntime();
  return new ExternalVehicleLookupService(runtime.repository, runtime.provider, runtime.accessScopes);
}

export function resetExternalLookupRuntimeForTests(): void { defaultPromise = undefined; }
