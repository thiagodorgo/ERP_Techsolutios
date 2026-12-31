import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  VehicleType,
  CreateVehicleTypeInput,
  ListVehicleTypeInput,
  ListVehicleTypeResult,
  UpdateVehicleTypeInput,
} from "./vehicle-types.types.js";
import { VehicleTypeError } from "./vehicle-types.types.js";
import type { VehicleTypeRepository } from "./vehicle-types.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaVehicleTypeRepository implements VehicleTypeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async findActiveByName(tenantId: string, name: string): Promise<VehicleType | undefined> {
    const record = await this.client.vehicleType.findFirst({ where: { tenant_id: tenantId, name, is_active: true } });
    return record ? mapVehicleTypeRecord(record) : undefined;
  }

  async create(input: CreateVehicleTypeInput): Promise<VehicleType> {
    try {
      const record = await this.client.vehicleType.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          category: input.category,
          description: input.description,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapVehicleTypeRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new VehicleTypeError(409, "VEHICLE_TYPE_CONFLICT", "vehicle_type_name_exists", "A vehicle type with this name already exists.");
      }
      throw error;
    }
  }

  async list(input: ListVehicleTypeInput): Promise<ListVehicleTypeResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.vehicleType.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.vehicleType.count({ where }),
    ]);
    return { items: items.map(mapVehicleTypeRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, vehicleTypeId: string): Promise<VehicleType | undefined> {
    const record = await this.client.vehicleType.findFirst({ where: { tenant_id: tenantId, id: vehicleTypeId } });
    return record ? mapVehicleTypeRecord(record) : undefined;
  }

  async update(input: UpdateVehicleTypeInput): Promise<VehicleType | undefined> {
    try {
      const updated = await this.client.vehicleType.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.vehicleTypeId },
        data: compactRecord({
          name: input.name,
          category: input.category,
          description: input.description,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapVehicleTypeRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new VehicleTypeError(409, "VEHICLE_TYPE_CONFLICT", "vehicle_type_name_exists", "A vehicle type with this name already exists.");
      }
      throw error;
    }
  }
}

export class RlsPrismaVehicleTypeRepository implements VehicleTypeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  findActiveByName(tenantId: string, name: string): Promise<VehicleType | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaVehicleTypeRepository(tx).findActiveByName(tenantId, name));
  }

  create(input: CreateVehicleTypeInput): Promise<VehicleType> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleTypeRepository(tx).create(input));
  }

  list(input: ListVehicleTypeInput): Promise<ListVehicleTypeResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleTypeRepository(tx).list(input));
  }

  findById(tenantId: string, vehicleTypeId: string): Promise<VehicleType | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaVehicleTypeRepository(tx).findById(tenantId, vehicleTypeId));
  }

  update(input: UpdateVehicleTypeInput): Promise<VehicleType | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleTypeRepository(tx).update(input));
  }
}

export async function createPrismaVehicleTypeRepository(): Promise<RlsPrismaVehicleTypeRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaVehicleTypeRepository(prisma);
}

function buildWhere(input: ListVehicleTypeInput): Prisma.VehicleTypeWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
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

function mapVehicleTypeRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly category: string;
  readonly description: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): VehicleType {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    category: record.category as VehicleType["category"],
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