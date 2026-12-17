import { env } from "../../config/env.js";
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
    };
  }
  // memory/dev: sem leitor de escopo → resolveScope organizacional (comportamento de dev honesto).
  return { repository: getMemoryAuctionLotDispatchRepositoryForTests() };
}

export async function createDefaultAuctionLotDispatchService(): Promise<AuctionLotDispatchService> {
  singleton ??= buildParts().then(({ repository, accessScopes }) => new AuctionLotDispatchService(repository, accessScopes));
  return singleton;
}

export function resetAuctionLotDispatchRuntimeForTests(): void {
  singleton = undefined;
}