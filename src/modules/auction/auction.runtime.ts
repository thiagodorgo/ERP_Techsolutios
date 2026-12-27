import { env } from "../../config/env.js";
import { RlsYardBranchReader, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import type { UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import {
  getMemoryAuctionLotDispatchRepositoryForTests,
  type AuctionLotDispatchRepository,
} from "./auction-lot-dispatch.repository.js";
import { AuctionLotDispatchService } from "./auction-lot-dispatch.service.js";

// B-LEG-M06-09 (F1) — wiring DEFAULT do serviço de envio de lote ao leiloeiro (memory×prisma pelo
// mesmo env-gate de CORE_SAAS_PERSISTENCE). Singleton de processo; em prisma monta o repositório
// RLS-born + o leitor de escopo (RlsUserAccessScopeRepository) via import dinâmico (database/prisma
// só é carregado no braço prisma — nunca no import estático do grafo).
let singleton: Promise<AuctionLotDispatchService> | undefined;

async function buildParts(): Promise<{
  repository: AuctionLotDispatchRepository;
  accessScopes?: UserAccessScopeReader;
  yardBranches?: YardBranchReader;
}> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const [{ prisma }, { RlsUserAccessScopeRepository }, { PrismaAuctionLotDispatchRepository }] = await Promise.all([
      import("../../database/prisma.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
      import("./auction-lot-dispatch-prisma.repository.js"),
    ]);
    return {
      repository: new PrismaAuctionLotDispatchRepository(prisma),
      accessScopes: new RlsUserAccessScopeRepository(prisma),
      yardBranches: new RlsYardBranchReader(prisma),
    };
  }
  // memory/dev injeta um leitor explícito; o serviço em si continua fail-closed quando o leitor falta.
  return {
    repository: getMemoryAuctionLotDispatchRepositoryForTests(),
    accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  };
}

export async function createDefaultAuctionLotDispatchService(): Promise<AuctionLotDispatchService> {
  singleton ??= buildParts().then(({ repository, accessScopes, yardBranches }) => new AuctionLotDispatchService(repository, accessScopes, {
    senderDomain: env.AUCTION_LOT_SENDER_DOMAIN,
    providerAvailable: false,
    portalBaseUrl: env.PORTAL_CORS_ORIGINS[0] ?? "",
  }, yardBranches));
  return singleton;
}

export function resetAuctionLotDispatchRuntimeForTests(): void {
  singleton = undefined;
}
