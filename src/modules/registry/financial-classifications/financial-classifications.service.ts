import { env } from "../../../config/env.js";
import {
  InMemoryCostCenterRepository,
  InMemoryFinancialCategoryRepository,
  type CostCenterRepository,
  type FinancialCategoryRepository,
} from "./financial-classifications.repository.js";
import type {
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
  FinancialClassificationActorContext,
  ListCostCenterInput,
  ListCostCenterResult,
  ListFinancialCategoryInput,
  ListFinancialCategoryResult,
  UpdateCostCenterInput,
  UpdateFinancialCategoryInput,
} from "./financial-classifications.types.js";
import { FinancialClassificationError } from "./financial-classifications.types.js";
import {
  parseKind,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalDescription,
  parseOptionalKind,
  parseOptionalSearch,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./financial-classifications.validators.js";

type RawRecord = Record<string, unknown>;

// Uma instância serve os DOIS cadastros da mesma tela (abas Centros de Custo / Origens / Históricos).
export class FinancialClassificationService {
  constructor(
    private readonly costCenters: CostCenterRepository,
    private readonly categories: FinancialCategoryRepository,
  ) {}

  async listCostCenters(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ListCostCenterResult> {
    const input: ListCostCenterInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.costCenters.list(input);
  }

  async createCostCenter(actor: FinancialClassificationActorContext, body: RawRecord): Promise<CostCenter> {
    const input: CreateCostCenterInput = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    return this.costCenters.create(input);
  }

  async getCostCenter(actor: FinancialClassificationActorContext, costCenterId: string): Promise<CostCenter> {
    const item = await this.costCenters.findById(actor.tenantId, parseRequiredUuid(costCenterId, "costCenterId"));
    if (!item) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    return item;
  }

  async updateCostCenter(actor: FinancialClassificationActorContext, costCenterId: string, body: RawRecord): Promise<CostCenter> {
    const input: UpdateCostCenterInput = {
      tenantId: actor.tenantId,
      costCenterId: parseRequiredUuid(costCenterId, "costCenterId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.costCenters.update(input);
    if (!updated) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    return updated;
  }

  async listCategories(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ListFinancialCategoryResult> {
    const input: ListFinancialCategoryInput = {
      tenantId: actor.tenantId,
      kind: parseOptionalKind(query.kind),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.categories.list(input);
  }

  async createCategory(actor: FinancialClassificationActorContext, body: RawRecord): Promise<FinancialCategory> {
    // O fluxo de tenant SEMPRE cria categoria da organização (nunca global). O catálogo global
    // ("empresa 1" do velho) é carregado pelo M14/plataforma, fora deste fluxo.
    const input: CreateFinancialCategoryInput = {
      tenantId: actor.tenantId,
      kind: parseKind(body.kind),
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    return this.categories.create(input);
  }

  async getCategory(actor: FinancialClassificationActorContext, financialCategoryId: string): Promise<FinancialCategory> {
    const item = await this.categories.findVisibleById(actor.tenantId, parseRequiredUuid(financialCategoryId, "financialCategoryId"));
    if (!item) {
      throw new FinancialClassificationError(404, "FINANCIAL_CATEGORY_NOT_FOUND", "not_found", "Financial category was not found.");
    }
    return item;
  }

  async updateCategory(actor: FinancialClassificationActorContext, financialCategoryId: string, body: RawRecord): Promise<FinancialCategory> {
    const input: UpdateFinancialCategoryInput = {
      tenantId: actor.tenantId,
      financialCategoryId: parseRequiredUuid(financialCategoryId, "financialCategoryId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.categories.update(input);
    if (!updated) {
      throw new FinancialClassificationError(404, "FINANCIAL_CATEGORY_NOT_FOUND", "not_found", "Financial category was not found.");
    }
    return updated;
  }
}

const memoryCostCenters = new InMemoryCostCenterRepository();
const memoryCategories = new InMemoryFinancialCategoryRepository();
let defaultServicePromise: Promise<FinancialClassificationService> | undefined;

export function createMemoryFinancialClassificationService(): FinancialClassificationService {
  return new FinancialClassificationService(memoryCostCenters, memoryCategories);
}

export function getMemoryCostCenterRepositoryForTests(): InMemoryCostCenterRepository {
  return memoryCostCenters;
}

export function getMemoryFinancialCategoryRepositoryForTests(): InMemoryFinancialCategoryRepository {
  return memoryCategories;
}

export async function createDefaultFinancialClassificationService(): Promise<FinancialClassificationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialClassificationService();
  }
  defaultServicePromise ??= createPrismaFinancialClassificationService();
  return defaultServicePromise;
}

export function resetFinancialClassificationRuntimeForTests(): void {
  memoryCostCenters.reset();
  memoryCategories.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialClassificationService(): Promise<FinancialClassificationService> {
  const { createPrismaCostCenterRepository, createPrismaFinancialCategoryRepository } = await import(
    "./financial-classifications-prisma.repository.js"
  );
  const [costCenters, categories] = await Promise.all([
    createPrismaCostCenterRepository(),
    createPrismaFinancialCategoryRepository(),
  ]);
  return new FinancialClassificationService(costCenters, categories);
}