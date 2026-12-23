import { env } from "../../config/env.js";
import {
  InMemoryFinancialInstitutionRepository,
  type FinancialInstitutionRepository,
} from "./financial-institution.repository.js";
import type {
  FinancialInstitution,
  FinancialInstitutionActorContext,
  ListFinancialInstitutionsResult,
  UpdateFinancialInstitutionInput,
} from "./financial-institution.types.js";
import { FinancialInstitutionError } from "./financial-institution.types.js";
import {
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalAliases,
  parseOptionalSearch,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./financial-institution.validators.js";

type RawRecord = Record<string, unknown>;

export class FinancialInstitutionService {
  constructor(private readonly repository: FinancialInstitutionRepository) {}

  async list(actor: FinancialInstitutionActorContext, query: RawRecord): Promise<ListFinancialInstitutionsResult> {
    return this.repository.list({
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async create(actor: FinancialInstitutionActorContext, body: RawRecord): Promise<FinancialInstitution> {
    return this.repository.create({
      tenantId: actor.tenantId,
      name: parseName(body.name),
      aliases: parseOptionalAliases(body.aliases),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
    });
  }

  async get(actor: FinancialInstitutionActorContext, financialInstitutionId: string): Promise<FinancialInstitution> {
    const institution = await this.repository.findById(
      actor.tenantId,
      parseRequiredUuid(financialInstitutionId, "financialInstitutionId"),
    );

    if (!institution) {
      throw new FinancialInstitutionError(404, "FINANCIAL_INSTITUTION_NOT_FOUND", "not_found", "Financial institution was not found.");
    }

    return institution;
  }

  async update(actor: FinancialInstitutionActorContext, financialInstitutionId: string, body: RawRecord): Promise<FinancialInstitution> {
    const current = await this.get(actor, financialInstitutionId);
    if (current.tenantId === undefined) {
      throw new FinancialInstitutionError(403, "FINANCIAL_INSTITUTION_FORBIDDEN", "global_catalog_read_only", "Global financial institutions can only be changed by the platform.");
    }
    const input: UpdateFinancialInstitutionInput = {
      tenantId: actor.tenantId,
      financialInstitutionId: parseRequiredUuid(financialInstitutionId, "financialInstitutionId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      aliases: parseOptionalAliases(body.aliases),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(input);

    if (!updated) {
      throw new FinancialInstitutionError(404, "FINANCIAL_INSTITUTION_NOT_FOUND", "not_found", "Financial institution was not found.");
    }

    return updated;
  }
}

const memoryRepository = new InMemoryFinancialInstitutionRepository();
let defaultServicePromise: Promise<FinancialInstitutionService> | undefined;

export function createMemoryFinancialInstitutionService(): FinancialInstitutionService {
  return new FinancialInstitutionService(memoryRepository);
}

export function getMemoryFinancialInstitutionRepositoryForTests(): InMemoryFinancialInstitutionRepository {
  return memoryRepository;
}

// B-LEG-M12-07 — ponte para o módulo de processos: resolve (id → nome) DENTRO do tenant, sem RBAC de rota.
// undefined = não existe naquela organização (ou id inválido). Usada pelo ImpoundService na seleção do lançamento.
export async function resolveFinancialInstitutionForTenant(tenantId: string, financialInstitutionId: string): Promise<{ id: string; name: string } | undefined> {
  const service = await createDefaultFinancialInstitutionService();
  try {
    const institution = await service.get({ tenantId, userId: "system", roles: [], permissions: [] }, financialInstitutionId);
    return { id: institution.id, name: institution.name };
  } catch (error) {
    if (error instanceof FinancialInstitutionError && error.statusCode === 404) return undefined;
    throw error;
  }
}

export async function createDefaultFinancialInstitutionService(): Promise<FinancialInstitutionService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialInstitutionService();
  }

  defaultServicePromise ??= createPrismaFinancialInstitutionService();

  return defaultServicePromise;
}

export function resetFinancialInstitutionRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialInstitutionService(): Promise<FinancialInstitutionService> {
  const { createPrismaFinancialInstitutionRepository } = await import("./financial-institution-prisma.repository.js");
  const repository = await createPrismaFinancialInstitutionRepository();

  return new FinancialInstitutionService(repository);
}
