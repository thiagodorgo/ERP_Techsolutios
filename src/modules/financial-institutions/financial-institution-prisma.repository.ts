import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { FinancialInstitutionRepository } from "./financial-institution.repository.js";
import type {
  CreateFinancialInstitutionInput,
  FinancialInstitution,
  ListFinancialInstitutionsInput,
  ListFinancialInstitutionsResult,
  UpdateFinancialInstitutionInput,
} from "./financial-institution.types.js";
import { FinancialInstitutionError } from "./financial-institution.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type FinancialInstitutionScalarRecord = {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly name: string;
  readonly is_active: boolean;
  readonly aliases: Prisma.JsonValue | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export class PrismaFinancialInstitutionRepository implements FinancialInstitutionRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFinancialInstitutionInput): Promise<FinancialInstitution> {
    await this.assertNameAvailable(input.tenantId, input.name);

    try {
      const institution = await this.client.financialInstitution.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          is_active: input.isActive ?? true,
          aliases: input.aliases?.length ? (input.aliases as Prisma.InputJsonValue) : undefined,
          created_by: input.createdBy ?? null,
          updated_by: input.createdBy ?? null,
        },
      });

      return mapFinancialInstitutionRecord(institution);
    } catch (error) {
      throw translateFinancialInstitutionWriteError(error);
    }
  }

  async list(input: ListFinancialInstitutionsInput): Promise<ListFinancialInstitutionsResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialInstitution.findMany({
        where,
        orderBy: [{ name: "asc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.financialInstitution.count({ where }),
    ]);

    const creatorIds = [...new Set(items.map((item) => item.created_by).filter((id): id is string => id !== null))];
    const [creators, processCounts] = await Promise.all([
      creatorIds.length === 0
        ? Promise.resolve([])
        : this.client.user.findMany({
            where: { tenant_id: input.tenantId, id: { in: creatorIds } },
            select: { id: true, name: true },
          }),
      items.length === 0
        ? Promise.resolve([])
        : this.client.impoundProcess.groupBy({
            by: ["financial_institution_id"],
            where: {
              tenant_id: input.tenantId,
              financial_institution_id: { in: items.map((item) => item.id) },
              status: { in: ["RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"] },
            },
            _count: { _all: true },
          }),
    ]);
    const creatorNameById = new Map(creators.map((creator) => [creator.id, creator.name]));
    const processCountById = new Map(processCounts.map((entry) => [entry.financial_institution_id, entry._count._all]));

    return {
      items: items.map((item) => ({
        ...mapFinancialInstitutionRecord(item),
        processCount: processCountById.get(item.id) ?? 0,
        createdByName: item.created_by ? creatorNameById.get(item.created_by) : undefined,
      })),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, financialInstitutionId: string): Promise<FinancialInstitution | undefined> {
    const institution = await this.client.financialInstitution.findFirst({
      where: {
        id: financialInstitutionId,
        OR: [{ tenant_id: tenantId }, { tenant_id: null }],
      },
    });

    return institution ? mapFinancialInstitutionRecord(institution) : undefined;
  }

  async update(input: UpdateFinancialInstitutionInput): Promise<FinancialInstitution | undefined> {
    const current = await this.client.financialInstitution.findFirst({
      where: { id: input.financialInstitutionId, OR: [{ tenant_id: input.tenantId }, { tenant_id: null }] },
    });
    if (!current) return undefined;

    if (input.name !== undefined && input.name !== current.name) {
      await this.assertNameAvailable(input.tenantId, input.name);
    }

    try {
      const updated = await this.client.financialInstitution.updateManyAndReturn({
        where: { id: input.financialInstitutionId },
        data: compactRecord({
          name: input.name,
          aliases: input.aliases === undefined ? undefined : (input.aliases as Prisma.InputJsonValue),
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });

      if (!updated[0]) return undefined;

      return mapFinancialInstitutionRecord(updated[0]);
    } catch (error) {
      throw translateFinancialInstitutionWriteError(error);
    }
  }

  private async assertNameAvailable(tenantId: string, name: string): Promise<void> {
    const existing = await this.client.financialInstitution.findFirst({
      where: {
        OR: [{ tenant_id: tenantId }, { tenant_id: null }],
        name: { equals: name, mode: "insensitive" },
      },
      select: { id: true },
    });

    if (existing) {
      throw new FinancialInstitutionError(409, "FINANCIAL_INSTITUTION_CONFLICT", "duplicate_name", "A financial institution with this name already exists.");
    }
  }
}

export class RlsPrismaFinancialInstitutionRepository implements FinancialInstitutionRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialInstitutionInput): Promise<FinancialInstitution> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialInstitutionRepository(tx).create(input));
  }

  list(input: ListFinancialInstitutionsInput): Promise<ListFinancialInstitutionsResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialInstitutionRepository(tx).list(input));
  }

  findById(tenantId: string, financialInstitutionId: string): Promise<FinancialInstitution | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialInstitutionRepository(tx).findById(tenantId, financialInstitutionId));
  }

  update(input: UpdateFinancialInstitutionInput): Promise<FinancialInstitution | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialInstitutionRepository(tx).update(input));
  }
}

export async function createPrismaFinancialInstitutionRepository(): Promise<RlsPrismaFinancialInstitutionRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaFinancialInstitutionRepository(prisma);
}

function buildWhere(input: ListFinancialInstitutionsInput): Prisma.FinancialInstitutionWhereInput {
  return {
    OR: [{ tenant_id: input.tenantId }, { tenant_id: null }],
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search ? { name: { contains: input.search, mode: "insensitive" } } : {}),
  };
}

function mapFinancialInstitutionRecord(record: FinancialInstitutionScalarRecord): FinancialInstitution {
  return {
    id: record.id,
    tenantId: record.tenant_id ?? undefined,
    name: record.name,
    isActive: record.is_active,
    aliases: Array.isArray(record.aliases) ? record.aliases.filter((item): item is string => typeof item === "string") : undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function translateFinancialInstitutionWriteError(error: unknown): unknown {
  if (isPrismaErrorCode(error, "P2002")) {
    return new FinancialInstitutionError(409, "FINANCIAL_INSTITUTION_CONFLICT", "duplicate_name", "A financial institution with this name already exists.");
  }

  return error;
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
