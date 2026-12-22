import type { Prisma, PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE, parseBusinessDate } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { authorizationToday } from "./provider-vehicle-authorization-day.js";
import type {
  ProviderVehicle,
  CreateProviderVehicleInput,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
} from "./provider-vehicle.types.js";
import { AUTHORIZATION_EXPIRING_DAYS, ProviderVehicleError, addBusinessDays } from "./provider-vehicle.types.js";
import type { ChildActor, ProviderVehicleRepository } from "./provider-vehicle.repository.js";
import { resolveSupplierChildParentWhereInTx } from "../suppliers/supplier-access-scope.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaProviderVehicleRepository implements ProviderVehicleRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    try {
      // B-LEG-M09-03a (D345.3): pré-checagem de placa ATIVA duplicada do mesmo prestador.
      if (input.supplierId) {
        const duplicates = await this.findByPlate(input.tenantId, input.supplierId, input.plate);
        const activeDuplicate = duplicates.find((v) => v.isActive);
        if (activeDuplicate) {
          throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
        }
      }

      const vehicle = await this.client.providerVehicle.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: input.branchId ?? null,
          supplier_id: input.supplierId ?? null,
          plate: input.plate,
          kind: input.kind,
          is_active: input.isActive ?? true,
          authorized_until: input.authorizedUntil ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapVehicleRecord(vehicle);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
      }
      throw error;
    }
  }

  async list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    // B-LEG-M09-03a-v (462 §3): visibilidade do prestador pai pela relação, em adição aos filtros próprios.
    const parent = await resolveSupplierChildParentWhereInTx(this.client as Prisma.TransactionClient, { tenantId: input.tenantId, userId: input.actorUserId });
    const where: Prisma.ProviderVehicleWhereInput = { AND: [buildWhere(input), ...(parent ? [{ supplier: { is: parent } }] : [])] };
    const [items, total] = await Promise.all([
      this.client.providerVehicle.findMany({ where, orderBy: [{ created_at: "desc" }], take: input.limit, skip: input.offset }),
      this.client.providerVehicle.count({ where }),
    ]);
    return { items: items.map(mapVehicleRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const vehicle = await this.client.providerVehicle.findFirst({ where: { tenant_id: tenantId, id: vehicleId } });
    return vehicle ? mapVehicleRecord(vehicle) : undefined;
  }

  async findVisibleById(actor: ChildActor, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const parent = await resolveSupplierChildParentWhereInTx(this.client as Prisma.TransactionClient, actor);
    const vehicle = await this.client.providerVehicle.findFirst({
      where: { tenant_id: actor.tenantId, id: vehicleId, ...(parent ? { supplier: { is: parent } } : {}) },
    });
    return vehicle ? mapVehicleRecord(vehicle) : undefined;
  }

  async findByPlate(tenantId: string, supplierId: string, plate: string): Promise<ProviderVehicle[]> {
    const records = await this.client.providerVehicle.findMany({
      where: { tenant_id: tenantId, supplier_id: supplierId, plate },
      orderBy: [{ created_at: "desc" }],
    });
    return records.map(mapVehicleRecord);
  }

  async update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    try {
      // B-LEG-M09-03a (D345.3): pré-checagem de placa ATIVA duplicada do mesmo prestador
      // (quando a placa muda ou is_active vai para true).
      if (input.plate !== undefined || input.isActive === true || input.supplierId !== undefined) {
        const current = await this.findById(input.tenantId, input.vehicleId);
        if (!current) return undefined;
        const targetPlate = input.plate ?? current.plate;
        const targetSupplierId = input.supplierId !== undefined ? (input.supplierId ?? undefined) : current.supplierId;
        if (targetSupplierId) {
          const duplicates = await this.findByPlate(input.tenantId, targetSupplierId, targetPlate);
          const activeDuplicate = duplicates.find((v) => v.isActive && v.id !== input.vehicleId);
          if (activeDuplicate) {
            throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
          }
        }
      }

      const updated = await this.client.providerVehicle.updateManyAndReturn({
        // Renovação sem atropelar: a validade lida entra no WHERE do próprio UPDATE (janela de 1 ms: a coluna guarda
        // microssegundos e o Date do JS, milissegundos). Se outra pessoa mudou ou retirou a data, nenhuma linha casa.
        where: {
          tenant_id: input.tenantId,
          id: input.vehicleId,
          ...(input.expectedAuthorizedUntil !== undefined
            ? { authorized_until: { gte: input.expectedAuthorizedUntil, lt: new Date(input.expectedAuthorizedUntil.getTime() + 1) } }
            : {}),
        },
        data: compactRecord({
          plate: input.plate,
          kind: input.kind,
          supplier_id: nullable(input.supplierId),
          branch_id: nullable(input.branchId),
          authorized_until: input.authorizedUntil,
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapVehicleRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
      }
      throw error;
    }
  }
}

export class RlsPrismaProviderVehicleRepository implements ProviderVehicleRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).create(input));
  }

  list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).list(input));
  }

  findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findById(tenantId, vehicleId));
  }

  findVisibleById(actor: ChildActor, vehicleId: string): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findVisibleById(actor, vehicleId));
  }

  findByPlate(tenantId: string, supplierId: string, plate: string): Promise<ProviderVehicle[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findByPlate(tenantId, supplierId, plate));
  }

  update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).update(input));
  }
}

export async function createPrismaProviderVehicleRepository(): Promise<RlsPrismaProviderVehicleRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaProviderVehicleRepository(prisma);
}

function buildWhere(input: ListProviderVehicleInput): Prisma.ProviderVehicleWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    // Cada condição composta fica no seu próprio AND: nenhuma chave `OR` sobrescreve a outra.
    AND: [
      authorizationWhere(input),
      ...(input.search
        ? [
            {
              OR: [
                { plate: { contains: input.search, mode: "insensitive" as const } },
                { kind: { contains: input.search, mode: "insensitive" as const } },
              ],
            },
          ]
        : []),
    ],
  };
}

// "Dia anterior a D" na coluna: antes da meia-noite UTC de D, ou entre a meia-noite UTC e a meia-noite de São Paulo de D
// (esse intervalo é o dia anterior em São Paulo). A própria meia-noite UTC de D é a data pura de D e NÃO é anterior.
// É a mesma regra de `authorizationDayOf`, em duas comparações de instante que o índice entende.
function beforeDay(day: string): Prisma.ProviderVehicleWhereInput {
  const utcMidnight = new Date(`${day}T00:00:00.000Z`);
  const businessMidnight = parseBusinessDate(day);
  return { OR: [{ authorized_until: { lt: utcMidnight } }, { authorized_until: { gt: utcMidnight, lt: businessMidnight } }] };
}

// Situação da validade como filtro (a mesma conta de `authorizationStatusOf`):
// EXPIRED = anterior a hoje · EXPIRING = não anterior a hoje e anterior a hoje + 3 · VALID = não anterior a hoje + 3 · NONE = nulo.
function authorizationWhere(input: ListProviderVehicleInput): Prisma.ProviderVehicleWhereInput {
  if (input.authorization === undefined) return {};
  if (input.authorization === "NONE") return { authorized_until: null };
  const today = authorizationToday(input.now ?? new Date(), BUSINESS_TIMEZONE);
  const beforeToday = beforeDay(today);
  const beforeAfterExpiring = beforeDay(addBusinessDays(today, AUTHORIZATION_EXPIRING_DAYS + 1));
  const hasDate: Prisma.ProviderVehicleWhereInput = { authorized_until: { not: null } };
  switch (input.authorization) {
    case "EXPIRED":
      return beforeToday;
    case "EXPIRING":
      return { AND: [hasDate, { NOT: beforeToday }, beforeAfterExpiring] };
    case "VALID":
      return { AND: [hasDate, { NOT: beforeAfterExpiring }] };
  }
}

function mapVehicleRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string | null;
  readonly supplier_id: string | null;
  readonly plate: string;
  readonly kind: string;
  readonly is_active: boolean;
  readonly authorized_until: Date | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): ProviderVehicle {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    branchId: record.branch_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    plate: record.plate,
    kind: record.kind as ProviderVehicle["kind"],
    isActive: record.is_active,
    authorizedUntil: record.authorized_until ?? undefined,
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
