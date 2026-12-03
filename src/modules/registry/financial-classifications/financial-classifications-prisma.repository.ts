import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type {
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
  FinancialCategoryKind,
  ListCostCenterInput,
  ListCostCenterResult,
  ListFinancialCategoryInput,
  ListFinancialCategoryResult,
  ProvisionCostCenterInput,
  UpdateCostCenterInput,
  UpdateFinancialCategoryInput,
} from "./financial-classifications.types.js";
import { FinancialClassificationError, assertProtectedCostCenterEditable } from "./financial-classifications.types.js";
import { duplicateCategoryError, type CostCenterRepository, type FinancialCategoryRepository } from "./financial-classifications.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaCostCenterRepository implements CostCenterRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateCostCenterInput): Promise<CostCenter> {
    try {
      const record = await this.client.costCenter.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          description: input.description,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapCostCenterRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }

  async list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    const where = buildCostCenterWhere(input);
    const [items, total] = await Promise.all([
      this.client.costCenter.findMany({ where, orderBy: [{ created_at: "desc" }], take: input.limit, skip: input.offset }),
      this.client.costCenter.count({ where }),
    ]);
    return { items: items.map(mapCostCenterRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, id: costCenterId } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, system_key: systemKey } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async findByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, name } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async provision(input: ProvisionCostCenterInput): Promise<CostCenter> {
    try {
      const record = await this.client.costCenter.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          system_key: input.systemKey,
          is_active: true,
          created_by: input.createdBy,
          updated_by: input.createdBy,
        },
      });
      return mapCostCenterRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }

  async update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    try {
      const currentRecord = await this.client.costCenter.findFirst({ where: { tenant_id: input.tenantId, id: input.costCenterId } });
      if (!currentRecord) return undefined;
      assertProtectedCostCenterEditable(mapCostCenterRecord(currentRecord), input);
      const updated = await this.client.costCenter.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.costCenterId },
        data: compactRecord({
          name: input.name,
          description: input.description,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapCostCenterRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }
}

export class PrismaFinancialCategoryRepository implements FinancialCategoryRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    try {
      const record = await this.client.financialCategory.create({
        data: {
          tenant_id: input.tenantId ?? null,
          kind: input.kind,
          name: input.name,
          description: input.description,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapFinancialCategoryRecord(record);
    } catch (error) {
      // B-LEG-M04-01 — índice único PARCIAL (tenant, kind, name) entre ativos → 409 duplicate_name.
      if (isUniqueViolation(error)) throw duplicateCategoryError();
      throw error;
    }
  }

  async list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    const where = buildFinancialCategoryWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialCategory.findMany({ where, orderBy: [{ created_at: "desc" }], take: input.limit, skip: input.offset }),
      this.client.financialCategory.count({ where }),
    ]);
    return { items: items.map(mapFinancialCategoryRecord), total, limit: input.limit, offset: input.offset };
  }

  async findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    const record = await this.client.financialCategory.findFirst({
      where: { id: financialCategoryId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return record ? mapFinancialCategoryRecord(record) : undefined;
  }

  async update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    try {
      const updated = await this.client.financialCategory.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.financialCategoryId },
        data: compactRecord({
          name: input.name,
          description: input.description,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapFinancialCategoryRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicateCategoryError();
      throw error;
    }
  }
}

export class RlsCostCenterRepository implements CostCenterRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateCostCenterInput): Promise<CostCenter> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).create(input));
  }
  list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).list(input));
  }
  findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findById(tenantId, costCenterId));
  }
  findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findBySystemKey(tenantId, systemKey));
  }
  findByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findByName(tenantId, name));
  }
  provision(input: ProvisionCostCenterInput): Promise<CostCenter> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).provision(input));
  }
  update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).update(input));
  }
}

export class RlsFinancialCategoryRepository implements FinancialCategoryRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    const tenantId = input.tenantId ?? "";
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).create(input));
  }
  list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).list(input));
  }
  findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).findVisibleById(tenantId, financialCategoryId));
  }
  update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).update(input));
  }
}

export async function createPrismaCostCenterRepository(): Promise<RlsCostCenterRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsCostCenterRepository(prisma);
}

export async function createPrismaFinancialCategoryRepository(): Promise<RlsFinancialCategoryRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsFinancialCategoryRepository(prisma);
}

function buildCostCenterWhere(input: ListCostCenterInput): Prisma.CostCenterWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? { OR: [{ name: { contains: input.search, mode: "insensitive" } }, { description: { contains: input.search, mode: "insensitive" } }] }
      : {}),
  };
}

function buildFinancialCategoryWhere(input: ListFinancialCategoryInput): Prisma.FinancialCategoryWhereInput {
  const scope: Prisma.FinancialCategoryWhereInput = { OR: [{ tenant_id: null }, { tenant_id: input.tenantId }] };
  const filters: Prisma.FinancialCategoryWhereInput[] = [];
  if (input.kind !== undefined) filters.push({ kind: input.kind });
  if (input.isActive !== undefined) filters.push({ is_active: input.isActive });
  if (input.search) {
    filters.push({
      OR: [{ name: { contains: input.search, mode: "insensitive" } }, { description: { contains: input.search, mode: "insensitive" } }],
    });
  }
  return { AND: [scope, ...filters] };
}

function mapCostCenterRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly system_key: string | null;
  readonly description: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): CostCenter {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    systemKey: record.system_key ?? undefined,
    description: record.description ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapFinancialCategoryRecord(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly kind: string;
  readonly name: string;
  readonly description: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FinancialCategory {
  return {
    id: record.id,
    tenantId: record.tenant_id ?? undefined,
    kind: record.kind as FinancialCategoryKind,
    name: record.name,
    description: record.description ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}