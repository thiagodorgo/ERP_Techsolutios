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
import { DEFAULT_COST_CENTER_NAME, DEFAULT_COST_CENTER_SYSTEM_KEY, FinancialClassificationError, assertProtectedCostCenterEditable } from "./financial-classifications.types.js";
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
    const parsedId = parseRequiredUuid(costCenterId, "costCenterId");
    const current = await this.costCenters.findById(actor.tenantId, parsedId);
    if (!current) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    const input: UpdateCostCenterInput = {
      tenantId: actor.tenantId,
      costCenterId: parsedId,
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    // B-LEG-M04-01 (A-03) — o padrão protegido (systemKey) não aceita renomear/descrever/inativar.
    assertProtectedCostCenterEditable(current, input);
    if (current.systemKey !== undefined) return current;
    const updated = await this.costCenters.update(input);
    if (!updated) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    return updated;
  }

  // B-LEG-M04-01 (A-03) — provisionamento idempotente do padrão protegido "Administrativo".
  // Idempotente: repetir devolve o MESMO registro. Colisão com cadastro comum preexistente de mesmo
  // nome NÃO promove pelo nome: o padrão nasce como "Administrativo.2" (e ".3" se ".2" existir…).
  async provisionDefaultCostCenter(tenantId: string, actorUserId?: string): Promise<CostCenter> {
    const existing = await this.costCenters.findBySystemKey(tenantId, DEFAULT_COST_CENTER_SYSTEM_KEY);
    if (existing) return existing;
    const name = await this.resolveDefaultCostCenterName(tenantId);
    return this.costCenters.provision({ tenantId, name, systemKey: DEFAULT_COST_CENTER_SYSTEM_KEY, createdBy: actorUserId });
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

  private async resolveDefaultCostCenterName(tenantId: string): Promise<string> {
    if (!(await this.costCenters.findByName(tenantId, DEFAULT_COST_CENTER_NAME))) {
      return DEFAULT_COST_CENTER_NAME;
    }
    let suffix = 2;
    while (await this.costCenters.findByName(tenantId, `${DEFAULT_COST_CENTER_NAME}.${suffix}`)) {
      suffix += 1;
    }
    return `${DEFAULT_COST_CENTER_NAME}.${suffix}`;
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

export async function provisionDefaultCostCenterForTenant(tenantId: string, actorUserId?: string): Promise<CostCenter> {
  return (await createDefaultFinancialClassificationService()).provisionDefaultCostCenter(tenantId, actorUserId);
}

export async function provisionDefaultCostCenterInMemory(tenantId: string, actorUserId?: string): Promise<CostCenter> {
  return createMemoryFinancialClassificationService().provisionDefaultCostCenter(tenantId, actorUserId);
}

export type DefaultCostCenterTenantPage = {
  readonly tenantIds: readonly string[];
  readonly nextCursor?: string;
};

export type DefaultCostCenterTenantSource = {
  listTenantIds(input: { readonly afterTenantId?: string; readonly limit: number }): Promise<DefaultCostCenterTenantPage>;
};

export type DefaultCostCenterReconciliationResult = {
  readonly scanned: number;
  readonly provisioned: number;
  readonly failed: number;
  readonly failedTenantIds: readonly string[];
  readonly lastCursor?: string;
};

// Reconciliação operacional para organizações anteriores ao B-LEG-M04-01. É paginada e retomável:
// repetir desde o início ou a partir de `afterTenantId` é seguro porque `systemKey` torna o provisionamento
// idempotente. Falha de uma organização não oculta as demais e volta nominalmente no resultado.
export async function reconcileDefaultCostCenters(
  source: DefaultCostCenterTenantSource,
  input: {
    readonly afterTenantId?: string;
    readonly pageSize?: number;
    readonly actorUserId?: string;
    readonly provision?: (tenantId: string, actorUserId?: string) => Promise<CostCenter>;
  } = {},
): Promise<DefaultCostCenterReconciliationResult> {
  const pageSize = input.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new Error("pageSize must be an integer between 1 and 500");
  }
  const provision = input.provision ?? provisionDefaultCostCenterForTenant;
  let cursor = input.afterTenantId;
  let scanned = 0;
  let provisioned = 0;
  const failedTenantIds: string[] = [];

  for (;;) {
    const page = await source.listTenantIds({ afterTenantId: cursor, limit: pageSize });
    for (const tenantId of page.tenantIds) {
      scanned += 1;
      try {
        await provision(tenantId, input.actorUserId);
        provisioned += 1;
      } catch {
        failedTenantIds.push(tenantId);
      }
    }
    if (!page.nextCursor || page.tenantIds.length === 0) break;
    cursor = page.nextCursor;
  }

  return {
    scanned,
    provisioned,
    failed: failedTenantIds.length,
    failedTenantIds,
    ...(cursor === undefined ? {} : { lastCursor: cursor }),
  };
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
