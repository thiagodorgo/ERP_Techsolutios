import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  TowDriver,
  CreateTowDriverInput,
  ListTowDriverInput,
  ListTowDriverResult,
  UpdateTowDriverInput,
  LinkUserToTowDriverInput,
} from "./tow-driver.types.js";
import { TowDriverError } from "./tow-driver.types.js";
import type { ChildActor, TowDriverRepository, TowDriverWriteCheck } from "./tow-driver.repository.js";
import { resolveSupplierChildParentWhereInTx } from "../suppliers/supplier-access-scope.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaTowDriverRepository implements TowDriverRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateTowDriverInput): Promise<TowDriver> {
    try {
      const driver = await this.client.towDriver.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: input.branchId ?? null,
          supplier_id: input.supplierId ?? null,
          full_name: input.fullName ?? null,
          yard_id: input.yardId ?? null,
          user_id: input.userId ?? null,
          usual_vehicle_id: input.usualVehicleId ?? null,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapDriverRecord(driver);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }
      throw error;
    }
  }

  async list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    // B-LEG-M09-03a-v (462 §3): visibilidade do prestador pai pela relação, em adição aos filtros próprios.
    const parent = await resolveSupplierChildParentWhereInTx(this.client as Prisma.TransactionClient, { tenantId: input.tenantId, userId: input.actorUserId });
    const yards = await this.yardFilter({ tenantId: input.tenantId, userId: input.actorUserId });
    const where: Prisma.TowDriverWhereInput = { AND: [buildWhere(input), ...yards, ...(parent ? [{ supplier: { is: parent } }] : [])] };
    const [items, total] = await Promise.all([
      this.client.towDriver.findMany({ where, orderBy: [{ created_at: "desc" }], take: input.limit, skip: input.offset }),
      this.client.towDriver.count({ where }),
    ]);
    return { items: items.map(mapDriverRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    const driver = await this.client.towDriver.findFirst({ where: { tenant_id: tenantId, id: driverId } });
    return driver ? mapDriverRecord(driver) : undefined;
  }

  async findVisibleById(actor: ChildActor, driverId: string): Promise<TowDriver | undefined> {
    const parent = await resolveSupplierChildParentWhereInTx(this.client as Prisma.TransactionClient, actor);
    const yards = await this.yardFilter(actor);
    const driver = await this.client.towDriver.findFirst({
      where: { AND: [{ tenant_id: actor.tenantId, id: driverId }, ...yards, ...(parent ? [{ supplier: { is: parent } }] : [])] },
    });
    return driver ? mapDriverRecord(driver) : undefined;
  }

  // Leitura por pátio de lotação: quem vê a empresa inteira vê todos; quem não vê, só os dos pátios do alcance
  // efetivo. Guincheiro sem pátio não pertence a pátio nenhum e fica fora.
  private async yardFilter(actor: ChildActor): Promise<Prisma.TowDriverWhereInput[]> {
    const reach = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, actor);
    return reach.organizationWide ? [] : [{ yard_id: { in: [...reach.yardIds] } }];
  }

  // O vínculo já existente só volta a quem alcança o pátio dele.
  private async assertReusable(actor: ChildActor, existing: TowDriver): Promise<void> {
    const reach = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, actor);
    if (!canAccessRequiredYard(reach, existing.yardId)) {
      throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
    }
  }

  async findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    const driver = await this.client.towDriver.findFirst({
      where: { tenant_id: tenantId, user_id: userId, is_active: true },
    });
    return driver ? mapDriverRecord(driver) : undefined;
  }

  async findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]> {
    const drivers = await this.client.towDriver.findMany({
      where: { tenant_id: tenantId, user_id: userId, is_active: true },
    });
    return drivers.map(mapDriverRecord);
  }

  async linkUserToDriver(input: LinkUserToTowDriverInput): Promise<TowDriver> {
    try {
      // Check for existing active driver with same user (unique partial)
      const existing = await this.findByUserId(input.tenantId, input.userId);
      if (existing) {
        if (existing.supplierId === input.supplierId) {
          await this.assertReusable({ tenantId: input.tenantId, userId: input.createdBy }, existing);
          return existing;
        }
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }

      const driver = await this.client.towDriver.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          supplier_id: input.supplierId,
          full_name: input.fullName,
          yard_id: input.yardId,
          usual_vehicle_id: input.usualVehicleId ?? null,
          is_active: true,
          created_by: input.createdBy,
          updated_by: input.createdBy,
        },
      });
      return mapDriverRecord(driver);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.findByUserId(input.tenantId, input.userId);
        if (existing) {
          if (existing.supplierId === input.supplierId) {
            await this.assertReusable({ tenantId: input.tenantId, userId: input.createdBy }, existing);
            return existing;
          }
          throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
        }
      }
      throw error;
    }
  }

  async update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined> {
    if (check) {
      // A linha fica travada até o fim da transação: o pátio conferido é o mesmo que a gravação altera.
      const locked = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM tow_drivers
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.driverId}::uuid
        FOR UPDATE`;
      if (locked.length !== 1) return undefined;
      const current = await this.findById(input.tenantId, input.driverId);
      if (!current) return undefined;
      await check(current, this.client as Prisma.TransactionClient);
    }
    try {
      const updated = await this.client.towDriver.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.driverId },
        data: compactRecord({
          full_name: input.fullName ?? undefined,
          supplier_id: nullable(input.supplierId),
          branch_id: nullable(input.branchId),
          usual_vehicle_id: nullable(input.usualVehicleId),
          yard_id: nullable(input.yardId),
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapDriverRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }
      throw error;
    }
  }
}

export class RlsPrismaTowDriverRepository implements TowDriverRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateTowDriverInput): Promise<TowDriver> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).create(input));
  }

  list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).list(input));
  }

  findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findById(tenantId, driverId));
  }

  findVisibleById(actor: ChildActor, driverId: string): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => new PrismaTowDriverRepository(tx).findVisibleById(actor, driverId));
  }

  findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findByUserId(tenantId, userId));
  }

  findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findActiveByUserId(tenantId, userId));
  }

  linkUserToDriver(input: LinkUserToTowDriverInput): Promise<TowDriver> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).linkUserToDriver(input));
  }

  update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).update(input, check));
  }
}

export async function createPrismaTowDriverRepository(): Promise<RlsPrismaTowDriverRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaTowDriverRepository(prisma);
}

function buildWhere(input: ListTowDriverInput): Prisma.TowDriverWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? {
          OR: [
            { full_name: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapDriverRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string | null;
  readonly supplier_id: string | null;
  readonly full_name: string | null;
  readonly user_id: string | null;
  readonly usual_vehicle_id: string | null;
  readonly yard_id: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): TowDriver {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    branchId: record.branch_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    fullName: record.full_name ?? undefined,
    userId: record.user_id ?? undefined,
    usualVehicleId: record.usual_vehicle_id ?? undefined,
    yardId: record.yard_id ?? undefined,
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

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
