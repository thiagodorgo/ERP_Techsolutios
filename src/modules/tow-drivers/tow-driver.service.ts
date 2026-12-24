import { env } from "../../config/env.js";
import type { MobileTowDeps } from "../mobile/mobile-tow-access.js";
import { InMemoryProviderVehicleRepository } from "../provider-vehicles/provider-vehicle.repository.js";
import { getMemorySupplierRepositoryForTests } from "../suppliers/supplier.service.js";
import {
  InMemoryTowDriverRepository,
  type TowDriverRepository,
} from "./tow-driver.repository.js";
import type {
  TowDriver,
  TowDriverActorContext,
  ListTowDriverInput,
  ListTowDriverResult,
  UpdateTowDriverInput,
  TowDriverMeInfo,
} from "./tow-driver.types.js";
import { TowDriverError } from "./tow-driver.types.js";
import {
  assertTowDriverComplete,
  parseLimit,
  parseOffset,
  parseOptionalSearch,
  parseOptionalUuid,
  parseRequiredFullName,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./tow-driver.validators.js";

type RawRecord = Record<string, unknown>;

export type UserLookup = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
};

export type UserResolver = (tenantId: string, userId: string) => Promise<UserLookup | undefined>;
export type VehicleSupplierResolver = (tenantId: string, vehicleId: string) => Promise<string | undefined>;
// B-CADASTROS-COMPLETOS (F7): o pátio de lotação tem de existir na mesma organização (404 uniforme) e caber no alcance do autor.
export type YardResolver = (tenantId: string, yardId: string, actorUserId: string) => Promise<boolean>;

export class TowDriverService {
  constructor(
    private readonly repository: TowDriverRepository,
    private readonly resolveUser?: UserResolver,
    private readonly resolveVehicleSupplier?: VehicleSupplierResolver,
    private readonly resolveYard?: YardResolver,
  ) {}

  async list(actor: TowDriverActorContext, query: RawRecord): Promise<ListTowDriverResult> {
    const input: ListTowDriverInput = {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      supplierId: parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: TowDriverActorContext, body: RawRecord): Promise<TowDriver> {
    const required = assertTowDriverComplete(
      body.full_name ?? body.fullName,
      body.supplier_id ?? body.supplierId,
      body.yard_id ?? body.yardId,
    );
    if (this.resolveYard && !(await this.resolveYard(actor.tenantId, required.yardId, actor.userId))) {
      throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
    }
    return this.repository.create({
      tenantId: actor.tenantId,
      fullName: required.fullName,
      supplierId: required.supplierId,
      yardId: required.yardId,
      branchId: parseOptionalUuid(body.branch_id ?? body.branchId, "branchId"),
      usualVehicleId: parseOptionalUuid(body.usual_vehicle_id ?? body.usualVehicleId, "usualVehicleId"),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: TowDriverActorContext, driverId: string): Promise<TowDriver> {
    const driver = await this.repository.findVisibleById({ tenantId: actor.tenantId, userId: actor.userId }, parseRequiredUuid(driverId, "driverId"));
    if (!driver) {
      throw new TowDriverError(404, "TOW_DRIVER_NOT_FOUND", "not_found", "Tow driver was not found.");
    }
    return driver;
  }

  async update(actor: TowDriverActorContext, driverId: string, body: RawRecord): Promise<TowDriver> {
    const existing = await this.get(actor, parseRequiredUuid(driverId, "driverId"));

    // B-CADASTROS-COMPLETOS (correção): o pátio ATUAL do registro também tem de caber no alcance de
    // quem edita, pela mesma régua do criar. Quem é do pátio A não edita, desativa nem puxa para si o
    // guincheiro lotado no pátio B. Guincheiro ainda sem pátio (veio da virada) segue editável por quem
    // tem a permissão, senão ninguém consegue completar o cadastro.
    if (existing.yardId && this.resolveYard && !(await this.resolveYard(actor.tenantId, existing.yardId, actor.userId))) {
      throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
    }

    // B-CADASTROS-COMPLETOS (correção): campo obrigatório enviado nulo/em branco vira recusa 400 com o
    // mesmo motivo que o criar usa (required_field/invalid_uuid), em vez de deixar o dado em silêncio;
    // campo ausente no corpo segue sem mexer.
    const input: UpdateTowDriverInput = {
      tenantId: actor.tenantId,
      driverId: existing.id,
      fullName: body.full_name !== undefined || body.fullName !== undefined
        ? parseRequiredFullName(body.full_name ?? body.fullName)
        : undefined,
      supplierId: body.supplier_id !== undefined || body.supplierId !== undefined
        ? parseRequiredUuid(body.supplier_id ?? body.supplierId, "supplierId")
        : undefined,
      branchId: body.branch_id !== undefined || body.branchId !== undefined
        ? parseOptionalUuid(body.branch_id ?? body.branchId, "branchId")
        : undefined,
      usualVehicleId: body.usual_vehicle_id !== undefined || body.usualVehicleId !== undefined
        ? parseOptionalUuid(body.usual_vehicle_id ?? body.usualVehicleId, "usualVehicleId")
        : undefined,
      yardId: body.yard_id !== undefined || body.yardId !== undefined
        ? parseRequiredUuid(body.yard_id ?? body.yardId, "yardId")
        : undefined,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };

    // B-CADASTROS-COMPLETOS (F7): trocar o pátio na edição grava e respeita o alcance de quem edita —
    // o novo pátio precisa existir na mesma organização e caber no alcance do autor (mesma régua do create).
    if (input.yardId && this.resolveYard && !(await this.resolveYard(actor.tenantId, input.yardId, actor.userId))) {
      throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
    }

    const updated = await this.repository.update(input);
    if (!updated) {
      throw new TowDriverError(404, "TOW_DRIVER_NOT_FOUND", "not_found", "Tow driver was not found.");
    }
    return updated;
  }

  async linkUserToDriver(actor: TowDriverActorContext, body: RawRecord): Promise<TowDriver> {
    const targetUserId = parseRequiredUuid(body.user_id ?? body.userId, "userId");
    const required = assertTowDriverComplete(
      body.full_name ?? body.fullName,
      body.supplier_id ?? body.supplierId,
      body.yard_id ?? body.yardId,
    );
    const supplierId = required.supplierId;
    const usualVehicleId = parseOptionalUuid(body.usual_vehicle_id ?? body.usualVehicleId, "usualVehicleId");
    if (this.resolveYard && !(await this.resolveYard(actor.tenantId, required.yardId, actor.userId))) {
      throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
    }

    // Validate user exists, is active, and is in the same tenant
    if (this.resolveUser) {
      const user = await this.resolveUser(actor.tenantId, targetUserId);
      if (!user) {
        throw new TowDriverError(404, "TOW_DRIVER_USER_NOT_FOUND", "user_not_found", "User was not found in this tenant.");
      }
      if (user.status !== "active") {
        throw new TowDriverError(400, "TOW_DRIVER_USER_INACTIVE", "user_inactive", "Cannot link an inactive user to a tow driver.");
      }
    }

    // If usual_vehicle_id provided, validate it belongs to the same supplier
    if (usualVehicleId && this.resolveVehicleSupplier) {
      const vehicleSupplierId = await this.resolveVehicleSupplier(actor.tenantId, usualVehicleId);
      if (!vehicleSupplierId) {
        throw new TowDriverError(404, "TOW_DRIVER_VEHICLE_NOT_FOUND", "vehicle_not_found", "Provider vehicle was not found.");
      }
      if (vehicleSupplierId !== supplierId) {
        throw new TowDriverError(400, "TOW_DRIVER_SUPPLIER_MISMATCH", "supplier_mismatch", "The usual vehicle must belong to the same supplier as the tow driver.");
      }
    }

    return this.repository.linkUserToDriver({
      tenantId: actor.tenantId,
      userId: targetUserId,
      supplierId,
      fullName: required.fullName,
      yardId: required.yardId,
      usualVehicleId,
      createdBy: actor.userId,
    });
  }

  async getMeInfo(tenantId: string, userId: string): Promise<TowDriverMeInfo | undefined> {
    const driver = await this.repository.findByUserId(tenantId, userId);
    if (!driver) return undefined;
    return {
      id: driver.id,
      supplierId: driver.supplierId,
      fullName: driver.fullName,
      usualVehicleId: driver.usualVehicleId,
    };
  }
}


export function createMemoryTowDriverService(): TowDriverService {
  return new TowDriverService(new InMemoryTowDriverRepository());
}
let defaultServicePromise: Promise<TowDriverService> | undefined = undefined;

export function createDefaultTowDriverService(): Promise<TowDriverService> {
  if (!defaultServicePromise) {
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      defaultServicePromise = createPrismaTowDriverService();
    } else {
      defaultServicePromise = Promise.resolve(new TowDriverService(new InMemoryTowDriverRepository()));
    }
  }
  return defaultServicePromise;
}

export function resetDefaultTowDriverService(): void {
  defaultServicePromise = undefined;
}

// B-LEG-M10-01p: repositórios de memória COMPARTILHADOS para os leitores do `access.tow`.
// A rota de bootstrap lê daqui via createTowAccessReaderDeps; os testes semeiam via getters.
// Isso os mantém separados do singleton `createDefaultTowDriverService` (cuja memória é própria),
// então semear o bootstrap não contamina o `/me`.
let sharedMemoryTowDriverRepository: InMemoryTowDriverRepository | undefined;
let sharedMemoryProviderVehicleRepository: InMemoryProviderVehicleRepository | undefined;

export function getMemoryTowDriverRepositoryForTests(): InMemoryTowDriverRepository {
  return (sharedMemoryTowDriverRepository ??= new InMemoryTowDriverRepository());
}

export function getMemoryProviderVehicleRepositoryForTests(): InMemoryProviderVehicleRepository {
  return (sharedMemoryProviderVehicleRepository ??= new InMemoryProviderVehicleRepository());
}

export function resetTowRuntimeForTests(): void {
  sharedMemoryTowDriverRepository?.reset();
  sharedMemoryProviderVehicleRepository?.reset();
}

// Fábrica de leitores do resolvedor puro `access.tow`: memória (compartilhada) ou Prisma+RLS,
// seguindo o mesmo seletor de persistência já usado pelos serviços.
export async function createTowAccessReaderDeps(): Promise<MobileTowDeps> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaTowDriverRepository } = await import("./tow-driver-prisma.repository.js");
    const { createPrismaSupplierRepository } = await import("../suppliers/supplier-prisma.repository.js");
    const { createPrismaProviderVehicleRepository } = await import("../provider-vehicles/provider-vehicle-prisma.repository.js");
    const [drivers, suppliers, vehicles] = await Promise.all([
      createPrismaTowDriverRepository(),
      createPrismaSupplierRepository(),
      createPrismaProviderVehicleRepository(),
    ]);
    return {
      findActiveDrivers: (tenantId, userId) => drivers.findActiveByUserId(tenantId, userId),
      findSupplier: async (tenantId, supplierId) => {
        const row = await suppliers.findById(tenantId, supplierId);
        return row ? { id: row.id, tenantId: row.tenantId, name: row.name } : undefined;
      },
      findVehicle: async (tenantId, vehicleId) => {
        const row = await vehicles.findById(tenantId, vehicleId);
        return row ? { id: row.id, tenantId: row.tenantId, plate: row.plate, kind: row.kind } : undefined;
      },
    };
  }

  const drivers = getMemoryTowDriverRepositoryForTests();
  const suppliers = getMemorySupplierRepositoryForTests();
  const vehicles = getMemoryProviderVehicleRepositoryForTests();
  return {
    findActiveDrivers: (tenantId, userId) => drivers.findActiveByUserId(tenantId, userId),
    findSupplier: async (tenantId, supplierId) => {
      const row = await suppliers.findById(tenantId, supplierId);
      return row ? { id: row.id, tenantId: row.tenantId, name: row.name } : undefined;
    },
    findVehicle: async (tenantId, vehicleId) => {
      const row = await vehicles.findById(tenantId, vehicleId);
      return row ? { id: row.id, tenantId: row.tenantId, plate: row.plate, kind: row.kind } : undefined;
    },
  };
}

async function createPrismaUserResolver(): Promise<UserResolver> {
  const { prisma } = await import("../../database/prisma.js");
  const { withTenantRls } = await import("../../database/rls.js");
  return async (tenantId, userId) => {
    const row = await withTenantRls(prisma, tenantId, (tx) =>
      tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId },
        select: { id: true, name: true, status: true },
      }),
    );
    return row ? { id: row.id, name: row.name, status: row.status } : undefined;
  };
}

async function createPrismaVehicleSupplierResolver(): Promise<VehicleSupplierResolver> {
  const { createPrismaProviderVehicleRepository } = await import("../provider-vehicles/provider-vehicle-prisma.repository.js");
  const vehicles = await createPrismaProviderVehicleRepository();
  return async (tenantId, vehicleId) =>
    (await vehicles.findById(tenantId, vehicleId))?.supplierId;
}

async function createPrismaYardResolver(): Promise<YardResolver> {
  const { prisma } = await import("../../database/prisma.js");
  const { withTenantRls } = await import("../../database/rls.js");
  const { readEffectiveReachInTx } = await import("../core-saas/access-scope/effective-reach.js");
  return async (tenantId, yardId, actorUserId) =>
    withTenantRls(prisma, tenantId, async (tx) => {
      const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { id: true } });
      if (!yard) return false;
      const reach = await readEffectiveReachInTx(tx, { tenantId, userId: actorUserId });
      return reach.organizationWide || reach.yardIds.has(yardId);
    });
}

async function createPrismaTowDriverService(): Promise<TowDriverService> {
  const { createPrismaTowDriverRepository } = await import("./tow-driver-prisma.repository.js");
  const [repository, resolveUser, resolveVehicleSupplier, resolveYard] = await Promise.all([
    createPrismaTowDriverRepository(),
    createPrismaUserResolver(),
    createPrismaVehicleSupplierResolver(),
    createPrismaYardResolver(),
  ]);
  return new TowDriverService(repository, resolveUser, resolveVehicleSupplier, resolveYard);
}
