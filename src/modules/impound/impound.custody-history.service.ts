import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { ImpoundAccessScopeFilter } from "./impound-prisma.repository.js";
import { InMemoryImpoundCustodyHistoryRepository, type ImpoundCustodyHistoryRepository } from "./impound.custody-history.repository.js";
import type { CustodyHistoryItem } from "./impound.custody-history.types.js";
import { ImpoundCustodyHistoryError } from "./impound.custody-history.types.js";
import type { ImpoundActorContext } from "./impound.types.js";
import { parseRequiredUuid } from "./impound.validators.js";

export class ImpoundCustodyHistoryService {
  constructor(
    private readonly repository: ImpoundCustodyHistoryRepository,
    private readonly scopeReader?: UserAccessScopeReader,
  ) {}

  // Ω-VID PR-09 — leitura sob `impound:read` (gate na rota, mesma do dossiê). O agrupamento por identidade é resolvido
  // no repositório numa ÚNICA consulta. 404 quando a lista volta VAZIA: um processo existente no tenant SEMPRE inclui
  // a si mesmo (isCurrent), então vazio ⟺ processo inexistente/cross-tenant (nunca vaza existência).
  // B-SEG-RECORTE-PATIO F07c — o usuário do pátio não vê outros pátios: processo fora do alcance cai no MESMO 404, e a
  // passagem do veículo por outro pátio some da lista. Sem leitor de alcance: 503 antes de qualquer consulta.
  async listCustodyHistory(actor: ImpoundActorContext, processId: string): Promise<readonly CustodyHistoryItem[]> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    if (!this.scopeReader) {
      throw new ImpoundCustodyHistoryError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const access = await resolveEffectiveActorAccessScope(this.scopeReader, actor);
    const scope: ImpoundAccessScopeFilter = access.organizationWide
      ? {}
      : { allowedYardIds: [...access.yardIds], allowedBranchIds: [...access.branchIds], allowedProfileIds: [...access.authorityIds] };
    const history = await this.repository.listCustodyHistory(actor.tenantId, validProcessId, scope);
    if (history.length === 0) {
      throw new ImpoundCustodyHistoryError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return history;
  }
}

const memoryRepository = new InMemoryImpoundCustodyHistoryRepository();
let defaultServicePromise: Promise<ImpoundCustodyHistoryService> | undefined;

export function createMemoryImpoundCustodyHistoryService(): ImpoundCustodyHistoryService {
  // Sem banco não há concessões: o leitor em memória devolve ORGANIZATION de forma explícita.
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  return new ImpoundCustodyHistoryService(memoryRepository, scopeReader);
}

export function getMemoryImpoundCustodyHistoryRepositoryForTests(): InMemoryImpoundCustodyHistoryRepository {
  return memoryRepository;
}

export async function createDefaultImpoundCustodyHistoryService(): Promise<ImpoundCustodyHistoryService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundCustodyHistoryService();
  }
  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaImpoundCustodyHistoryService(prisma));
  return defaultServicePromise;
}

export function resetImpoundCustodyHistoryRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

// Leitor canônico e repositório no MESMO client: o recorte e a consulta veem a mesma organização sob RLS.
export async function buildPrismaImpoundCustodyHistoryService(client: PrismaClient): Promise<ImpoundCustodyHistoryService> {
  const [{ RlsPrismaImpoundCustodyHistoryRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./impound.custody-history-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new ImpoundCustodyHistoryService(
    new RlsPrismaImpoundCustodyHistoryRepository(client),
    new RlsUserAccessScopeRepository(client), // segrecorte:F07c wire
  );
}
