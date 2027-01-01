import { acquirePricingLock } from "./pricing-lock.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  beforeBranchResourceLockForTests,
  canWriteBranchResourcesInTx,
  OUT_OF_BRANCH_SCOPE,
  type BranchResourceActor,
  type ReadableBranchResourceScope,
} from "../core-saas/access-scope/branch-resource-scope.js";
import type {
  PriceTable,
  PriceTableStatus,
  CreatePriceTableInput,
  ListPriceTableInput,
  ListPriceTableResult,
  UpdatePriceTableInput,
} from "./price-table.types.js";
import { PriceTableError } from "./price-table.types.js";
import type { FindPublishedInBucketInput, PriceTableRepository } from "./price-table.repository.js";

// Escritas usam a transação fornecida pelo chamador. O wrapper RLS abre a transação para o cliente raiz.
export class PrismaPriceTableRepository implements PriceTableRepository {
  constructor(private readonly client: Prisma.TransactionClient) {}

  async create(input: CreatePriceTableInput): Promise<PriceTable> {
    try {
      await acquirePricingLock(this.client, input.tenantId, "exclusive");
      const table = await this.client.priceTable.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          description: input.description ?? null,
          currency: input.currency,
          version: input.version,
          valid_from: input.validFrom ?? null,
          valid_to: input.validTo ?? null,
          status: input.status,
          is_active: input.isActive ?? true,
          scope: input.scope ?? null,
          vehicle_category: input.vehicleCategory ?? null,
          branch_id: input.branchId ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapPriceTableRecord(table);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PriceTableError(409, "PRICE_TABLE_CONFLICT", "duplicate_name", "A price table with this name already exists.");
      }
      throw error;
    }
  }

  async list(input: ListPriceTableInput): Promise<ListPriceTableResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.priceTable.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.priceTable.count({ where }),
    ]);
    return { items: items.map(mapPriceTableRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, priceTableId: string): Promise<PriceTable | undefined> {
    const table = await this.client.priceTable.findFirst({ where: { tenant_id: tenantId, id: priceTableId } });
    return table ? mapPriceTableRecord(table) : undefined;
  }

  async findPublishedInBucket(input: FindPublishedInBucketInput): Promise<PriceTable[]> {
    // F4 — filtro no SERVIDOR por bucket exato (scope/vehicle_category null→IS NULL) + sobreposição de janela
    // (valid_from <= to E valid_to >= from, com bordas NULL abertas). SEM take/skip → sem teto de página.
    const and: Prisma.PriceTableWhereInput[] = [];
    if (input.to !== null) and.push({ OR: [{ valid_from: null }, { valid_from: { lte: input.to } }] });
    if (input.from !== null) and.push({ OR: [{ valid_to: null }, { valid_to: { gte: input.from } }] });
    const items = await this.client.priceTable.findMany({
      where: {
        tenant_id: input.tenantId,
        status: "published",
        is_active: true,
        scope: input.scope,
        vehicle_category: input.vehicleCategory,
        branch_id: input.branchId ?? null,
        ...(and.length ? { AND: and } : {}),
      },
    });
    return items.map(mapPriceTableRecord);
  }

  async update(input: UpdatePriceTableInput, expectedBranchId: string | null): Promise<PriceTable | undefined> {
    try {
      await acquirePricingLock(this.client, input.tenantId, "exclusive");
      const updated = await this.client.priceTable.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.priceTableId, branch_id: expectedBranchId },
        data: compactRecord({
          name: input.name,
          description: nullable(input.description),
          currency: input.currency,
          version: input.version,
          valid_from: nullable(input.validFrom),
          valid_to: nullable(input.validTo),
          status: input.status,
          is_active: input.isActive,
          scope: input.scope,
          vehicle_category: input.vehicleCategory,
          branch_id: input.branchId,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapPriceTableRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new PriceTableError(409, "PRICE_TABLE_CONFLICT", "duplicate_name", "A price table with this name already exists.");
      }
      throw error;
    }
  }
}

export class RlsPrismaPriceTableRepository implements PriceTableRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  createInBranchScope(actor: BranchResourceActor, input: CreatePriceTableInput): Promise<PriceTable | typeof OUT_OF_BRANCH_SCOPE> {
    if (input.tenantId !== actor.tenantId) return Promise.resolve(OUT_OF_BRANCH_SCOPE);
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      await beforeBranchResourceLockForTests(actor);
      await acquirePricingLock(tx, actor.tenantId, "exclusive");
      const allowed = await canWriteBranchResourcesInTx(tx, actor, [input.branchId ?? null]);
      if (!allowed) return OUT_OF_BRANCH_SCOPE;
      return new PrismaPriceTableRepository(tx).create(input);
    }, { isolationLevel: "ReadCommitted" });
  }

  updateInBranchScope(
    actor: BranchResourceActor,
    input: UpdatePriceTableInput,
    expectedBranchId: string | null,
  ): Promise<PriceTable | undefined | typeof OUT_OF_BRANCH_SCOPE> {
    if (input.tenantId !== actor.tenantId) return Promise.resolve(OUT_OF_BRANCH_SCOPE);
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      await beforeBranchResourceLockForTests(actor);
      await acquirePricingLock(tx, actor.tenantId, "exclusive");
      const [table] = await tx.$queryRaw<Array<{ branch_id: string | null }>>`
        SELECT branch_id FROM price_tables
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${input.priceTableId}::uuid
        FOR NO KEY UPDATE /* segrecorte:F02b price-table-lock */
      `;
      if (!table || table.branch_id !== expectedBranchId) return undefined;
      const allowed = await canWriteBranchResourcesInTx(tx, actor, [table.branch_id, input.branchId ?? table.branch_id]);
      if (!allowed) return OUT_OF_BRANCH_SCOPE;
      return new PrismaPriceTableRepository(tx).update(input, expectedBranchId);
    }, { isolationLevel: "ReadCommitted" });
  }

  create(input: CreatePriceTableInput): Promise<PriceTable> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPriceTableRepository(tx).create(input));
  }

  list(input: ListPriceTableInput): Promise<ListPriceTableResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPriceTableRepository(tx).list(input));
  }

  findById(tenantId: string, priceTableId: string): Promise<PriceTable | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaPriceTableRepository(tx).findById(tenantId, priceTableId));
  }

  findPublishedInBucket(input: FindPublishedInBucketInput): Promise<PriceTable[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPriceTableRepository(tx).findPublishedInBucket(input));
  }

  update(input: UpdatePriceTableInput, expectedBranchId: string | null): Promise<PriceTable | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaPriceTableRepository(tx).update(input, expectedBranchId));
  }
}

export async function createPrismaPriceTableRepository(): Promise<RlsPrismaPriceTableRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaPriceTableRepository(prisma);
}

function buildWhere(input: ListPriceTableInput): Prisma.PriceTableWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.readable ? { AND: [readableBranchWhere(input.readable)] } : {}), // segrecorte:F02:list predicate
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { description: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

// O alcance entra em `AND` porque a busca textual já ocupa o `OR` do mesmo objeto. Sem alcance nenhum, o filtro é
// impossível: `{ OR: [] }` dentro de `AND` pode casar todas as linhas no Prisma.
export function readableBranchWhere(readable: ReadableBranchResourceScope): Prisma.PriceTableWhereInput {
  if (readable.organizationWide) return {};
  const reachable: Prisma.PriceTableWhereInput[] = [];
  if (readable.branchIds.size > 0) reachable.push({ branch_id: { in: [...readable.branchIds] } });
  if (readable.includesGlobal) reachable.push({ branch_id: null });
  if (reachable.length === 0) return { id: { in: [] } }; // segrecorte:F02:empty predicate
  return { OR: reachable };
}

function mapPriceTableRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly currency: string;
  readonly version: number;
  readonly valid_from: Date | null;
  readonly valid_to: Date | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly scope: string | null;
  readonly vehicle_category: string | null;
  readonly branch_id: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): PriceTable {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    description: record.description ?? undefined,
    currency: record.currency,
    version: record.version,
    validFrom: record.valid_from ?? undefined,
    validTo: record.valid_to ?? undefined,
    status: record.status as PriceTableStatus,
    isActive: record.is_active,
    scope: (record.scope ?? undefined) as PriceTable["scope"],
    vehicleCategory: record.vehicle_category ?? undefined,
    branchId: record.branch_id ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
