import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  Vehicle,
  CreateVehicleInput,
  ListVehiclesInput,
  ListVehiclesResult,
  UpdateVehicleInput,
  VehicleReader,
} from "./vehicle.types.js";
import { VehicleError } from "./vehicle.types.js";
import type { VehicleRepository, VehicleWriteCheck } from "./vehicle.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaVehicleRepository implements VehicleRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateVehicleInput): Promise<Vehicle> {
    try {
      const vehicle = await this.client.vehicle.create({
        data: {
          tenant_id: input.tenantId,
          plate: input.plate,
          model: input.model,
          type: input.type ?? null,
          year: input.year ?? null,
          status: input.status || "active",
          notes: input.notes ?? null,
          is_active: input.isActive ?? true,
          base_yard_id: input.baseYardId ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });

      return mapVehicleRecord(vehicle);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new VehicleError(409, "VEHICLE_CONFLICT", "duplicate_plate", "A vehicle with this plate already exists.");
      }

      throw error;
    }
  }

  list(input: ListVehiclesInput): Promise<ListVehiclesResult> {
    return this.page(input, buildWhere(input));
  }

  async listVisible(reader: VehicleReader, input: ListVehiclesInput): Promise<ListVehiclesResult> {
    // `AND`: a busca e o recorte têm cada um o seu `OR`; juntar os dois num só abriria a lista.
    const yards = await this.yardFilter(reader);
    return this.page(input, { AND: [buildWhere(input), ...yards] });
  }

  async findVisibleById(reader: VehicleReader, vehicleId: string): Promise<Vehicle | undefined> {
    const yards = await this.yardFilter(reader);
    const vehicle = await this.client.vehicle.findFirst({
      where: { AND: [{ tenant_id: reader.tenantId, id: vehicleId }, ...yards] },
    });

    return vehicle ? mapVehicleRecord(vehicle) : undefined;
  }

  // O pátio tem de existir na organização e caber no alcance de quem grava; os dois casos respondem igual.
  async canUseYard(reader: VehicleReader, yardId: string, requireActive = false): Promise<boolean> {
    const yard = await this.client.yard.findFirst({ where: { tenant_id: reader.tenantId, id: yardId, ...(requireActive ? { active: true } : {}) }, select: { id: true } });
    if (!yard) return false;
    const reach = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, reader);
    return reach.organizationWide || reach.yardIds.has(yardId);
  }

  // Quem vê a empresa inteira vê todas; quem é de pátio vê as dos pátios do alcance efetivo e as ainda sem base.
  private async yardFilter(reader: VehicleReader): Promise<Prisma.VehicleWhereInput[]> {
    const reach = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, reader);
    return reach.organizationWide ? [] : [{ OR: [{ base_yard_id: null }, { base_yard_id: { in: [...reach.yardIds] } }] }];
  }

  private async page(input: ListVehiclesInput, where: Prisma.VehicleWhereInput): Promise<ListVehiclesResult> {
    const [items, total] = await Promise.all([
      this.client.vehicle.findMany({
        where,
        orderBy: input.orderBy === "plate" ? [{ plate: "asc" }, { id: "asc" }] : [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.vehicle.count({ where }),
    ]);

    return {
      items: items.map(mapVehicleRecord),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, vehicleId: string): Promise<Vehicle | undefined> {
    const vehicle = await this.client.vehicle.findFirst({
      where: {
        tenant_id: tenantId,
        id: vehicleId,
      },
    });

    return vehicle ? mapVehicleRecord(vehicle) : undefined;
  }

  async update(input: UpdateVehicleInput, check?: VehicleWriteCheck): Promise<Vehicle | undefined> {
    if (check) {
      // A linha fica travada até o fim da transação: a base conferida é a mesma que a gravação altera.
      const locked = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM vehicles
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.vehicleId}::uuid
        FOR UPDATE`;
      if (locked.length !== 1) return undefined;
      const current = await this.findById(input.tenantId, input.vehicleId);
      if (!current) return undefined;
      await check(current, (yardId, requireActive) => this.canUseYard({ tenantId: input.tenantId, userId: input.updatedBy ?? "" }, yardId, requireActive));
    }
    try {
      const updated = await this.client.vehicle.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId,
          id: input.vehicleId,
        },
        data: compactRecord({
          plate: input.plate,
          model: input.model,
          type: nullable(input.type),
          year: nullable(input.year),
          status: input.status,
          notes: nullable(input.notes),
          is_active: input.isActive,
          base_yard_id: input.baseYardId,
          updated_by: nullable(input.updatedBy),
        }),
      });

      return updated[0] ? mapVehicleRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new VehicleError(409, "VEHICLE_CONFLICT", "duplicate_plate", "A vehicle with this plate already exists.");
      }

      throw error;
    }
  }
}

export class RlsPrismaVehicleRepository implements VehicleRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateVehicleInput): Promise<Vehicle> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleRepository(tx).create(input));
  }

  list(input: ListVehiclesInput): Promise<ListVehiclesResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleRepository(tx).list(input));
  }

  findById(tenantId: string, vehicleId: string): Promise<Vehicle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaVehicleRepository(tx).findById(tenantId, vehicleId));
  }

  update(input: UpdateVehicleInput, check?: VehicleWriteCheck): Promise<Vehicle | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaVehicleRepository(tx).update(input, check));
  }

  listVisible(reader: VehicleReader, input: ListVehiclesInput): Promise<ListVehiclesResult> {
    return withTenantRls(this.prismaClient, reader.tenantId, (tx) => new PrismaVehicleRepository(tx).listVisible(reader, input));
  }

  findVisibleById(reader: VehicleReader, vehicleId: string): Promise<Vehicle | undefined> {
    return withTenantRls(this.prismaClient, reader.tenantId, (tx) => new PrismaVehicleRepository(tx).findVisibleById(reader, vehicleId));
  }

  canUseYard(reader: VehicleReader, yardId: string, requireActive = false): Promise<boolean> {
    return withTenantRls(this.prismaClient, reader.tenantId, (tx) => new PrismaVehicleRepository(tx).canUseYard(reader, yardId, requireActive));
  }
}

export async function createPrismaVehicleRepository(): Promise<RlsPrismaVehicleRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaVehicleRepository(prisma);
}

function buildWhere(input: ListVehiclesInput): Prisma.VehicleWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? {
          OR: [
            { plate: { contains: input.search, mode: "insensitive" } },
            { model: { contains: input.search, mode: "insensitive" } },
            { type: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapVehicleRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly plate: string;
  readonly model: string;
  readonly type: string | null;
  readonly year: number | null;
  readonly status: string;
  readonly notes: string | null;
  readonly is_active: boolean;
  readonly base_yard_id: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Vehicle {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    plate: record.plate,
    model: record.model,
    type: record.type ?? undefined,
    year: record.year ?? undefined,
    status: record.status,
    notes: record.notes ?? undefined,
    isActive: record.is_active,
    baseYardId: record.base_yard_id ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "P2002"
  );
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
