import type { Prisma, PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import {
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
  yardBranchReaderInTx,
  type ReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import type { MobileTowDeps } from "../mobile/mobile-tow-access.js";
import { InMemoryProviderVehicleRepository } from "../provider-vehicles/provider-vehicle.repository.js";
import { PrismaProviderVehicleRepository } from "../provider-vehicles/provider-vehicle-prisma.repository.js";
import { getMemorySupplierRepositoryForTests } from "../suppliers/supplier.service.js";
import {
  InMemoryTowDriverRepository,
  type TowDriverRepository,
} from "./tow-driver.repository.js";
import { RlsPrismaTowDriverRepository } from "./tow-driver-prisma.repository.js";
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
// Só responde pelo equipamento que quem grava alcança (prestador, pátio e filial, a regra do cadastro de equipamentos): fora
// disso é o mesmo que inexistente. Com `tx`, lê o equipamento travado (FOR SHARE) na mesma transação da gravação.
export type VehicleSupplierResolver = (tenantId: string, vehicleId: string, actorUserId: string, tx?: Prisma.TransactionClient) => Promise<string | undefined>;
// B-CADASTROS-COMPLETOS (F7): o pátio de lotação tem de existir na mesma organização (404 uniforme) e caber no alcance do autor.
export type YardResolver = (tenantId: string, yardId: string, actorUserId: string, tx?: Prisma.TransactionClient) => Promise<boolean>;

// B-SEG-RECORTE-PATIO F10b — o leitor de alcance efetivo (pessoa → filiais/pátios), injetado no serviço; sem ele a
// operação falha fechada (503) antes de delegar ao repositório. O recorte legível soma a filial real dos pátios.
export type TowDriverScopeReader = UserAccessScopeReader & {
  readEffectiveReachForTenant?(userId: string, tenantId: string): Promise<EffectiveUserAccessScope>;
};

type TowDriverReach = { readonly scope: EffectiveUserAccessScope; readonly readable: ReadableBranchResourceScope };

export class TowDriverService {
  constructor(
    private readonly repository: TowDriverRepository,
    private readonly resolveUser?: UserResolver,
    private readonly resolveVehicleSupplier?: VehicleSupplierResolver,
    private readonly resolveYard?: YardResolver,
    scopeReader?: TowDriverScopeReader,
    private readonly yardBranches?: YardBranchReader,
  ) {
    this.scopeReader = scopeReader ?? (repository instanceof InMemoryTowDriverRepository ? memoryOrganizationScopeReader : undefined);
  }

  private readonly scopeReader: TowDriverScopeReader | undefined;

  async list(actor: TowDriverActorContext, query: RawRecord): Promise<ListTowDriverResult> {
    const { scope, readable } = await this.resolveReach(actor);
    const input: ListTowDriverInput = {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      supplierId: parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
      actorReach: scope,
      readable,
    };
    return this.repository.list(input);
  }

  async create(actor: TowDriverActorContext, body: RawRecord): Promise<TowDriver> {
    const { scope, readable } = await this.resolveReach(actor);
    const required = assertTowDriverComplete(
      body.full_name ?? body.fullName,
      body.supplier_id ?? body.supplierId,
      body.yard_id ?? body.yardId,
    );
    if (this.resolveYard && !(await this.resolveYard(actor.tenantId, required.yardId, actor.userId))) {
      throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
    }
    const usualVehicleId = parseOptionalUuid(body.usual_vehicle_id ?? body.usualVehicleId, "usualVehicleId");
    await this.assertUsualVehicle(actor, usualVehicleId, required.supplierId, 422);
    return this.repository.create({
      tenantId: actor.tenantId,
      fullName: required.fullName,
      supplierId: required.supplierId,
      yardId: required.yardId,
      branchId: parseOptionalUuid(body.branch_id ?? body.branchId, "branchId"),
      usualVehicleId,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      actorReach: scope,
      readable,
    });
  }

  async get(actor: TowDriverActorContext, driverId: string): Promise<TowDriver> {
    return (await this.findReadable(actor, driverId)).driver;
  }

  async update(actor: TowDriverActorContext, driverId: string, body: RawRecord): Promise<TowDriver> {
    const { scope, readable, driver: existing } = await this.findReadable(actor, driverId);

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
        ? parseOptionalUuid(body.usual_vehicle_id ?? body.usualVehicleId, "usualVehicleId") ?? null
        : undefined,
      yardId: body.yard_id !== undefined || body.yardId !== undefined
        ? parseRequiredUuid(body.yard_id ?? body.yardId, "yardId")
        : undefined,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
      actorReach: scope,
      readable,
    };

    // B-CADASTROS-COMPLETOS (F7/correção): o pátio ATUAL e o de DESTINO têm de caber no alcance de quem edita,
    // pela mesma régua do criar, conferidos na própria gravação (linha travada). Guincheiro ainda sem pátio
    // (veio da virada) segue editável por quem o enxerga, senão ninguém consegue completar o cadastro.
    const updated = await this.repository.update(input, async (current, tx) => {
      for (const yardId of [current.yardId, input.yardId]) {
        if (yardId && this.resolveYard && !(await this.resolveYard(actor.tenantId, yardId, actor.userId, tx))) {
          throw new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
        }
      }
      await this.assertUsualVehicle(actor, input.usualVehicleId, input.supplierId ?? current.supplierId, 422, tx);
    });
    if (!updated) {
      throw new TowDriverError(404, "TOW_DRIVER_NOT_FOUND", "not_found", "Tow driver was not found.");
    }
    return updated;
  }

  private async assertUsualVehicle(
    actor: TowDriverActorContext, vehicleId: string | null | undefined, supplierId: string | undefined, mismatchStatus: 400 | 422, tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!vehicleId || !this.resolveVehicleSupplier) return;
    const vehicleSupplierId = await this.resolveVehicleSupplier(actor.tenantId, vehicleId, actor.userId, tx);
    if (!vehicleSupplierId) throw vehicleNotFound();
    if (vehicleSupplierId !== supplierId) throw supplierMismatch(mismatchStatus);
  }

  async linkUserToDriver(actor: TowDriverActorContext, body: RawRecord): Promise<TowDriver> {
    const { scope, readable } = await this.resolveReach(actor);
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
    await this.assertUsualVehicle(actor, usualVehicleId, supplierId, 400);

    return this.repository.linkUserToDriver({
      tenantId: actor.tenantId,
      userId: targetUserId,
      supplierId,
      fullName: required.fullName,
      yardId: required.yardId,
      usualVehicleId,
      createdBy: actor.userId,
      actorReach: scope,
      readable,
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

  // Detalhe por ator: o repositório confere a visibilidade do prestador E o recorte de filial, na mesma transação.
  private async findReadable(
    actor: TowDriverActorContext,
    driverId: string,
  ): Promise<TowDriverReach & { readonly driver: TowDriver }> {
    const reach = await this.resolveReach(actor);
    const driver = await this.repository.findVisibleById(
      { tenantId: actor.tenantId, userId: actor.userId },
      parseRequiredUuid(driverId, "driverId"),
      reach.scope,
      reach.readable,
    );
    if (!driver) {
      throw new TowDriverError(404, "TOW_DRIVER_NOT_FOUND", "not_found", "Tow driver was not found.");
    }
    return { ...reach, driver };
  }

  private async resolveReach(actor: TowDriverActorContext): Promise<TowDriverReach> {
    if (!this.scopeReader) throw scopeReaderUnavailable();
    const scope = this.scopeReader.readEffectiveReachForTenant
      ? await this.scopeReader.readEffectiveReachForTenant(actor.userId, actor.tenantId)
      : await resolveActorAccessScope(this.scopeReader, actor);
    if (scope.organizationWide) {
      return { scope, readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } };
    }
    if (!this.yardBranches) throw scopeReaderUnavailable();
    return { scope, readable: await resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId) };
  }
}

function vehicleNotFound(): TowDriverError {
  return new TowDriverError(404, "TOW_DRIVER_VEHICLE_NOT_FOUND", "vehicle_not_found", "Provider vehicle was not found.");
}

function supplierMismatch(statusCode: number): TowDriverError {
  return new TowDriverError(statusCode, "TOW_DRIVER_SUPPLIER_MISMATCH", "supplier_mismatch", "The usual vehicle must belong to the same supplier as the tow driver.");
}

function scopeReaderUnavailable(): TowDriverError {
  return new TowDriverError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

// Em memória não há concessão persistida: o leitor devolve ORGANIZATION de forma EXPLÍCITA (nunca por ausência).
const memoryOrganizationScopeReader: TowDriverScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  readEffectiveReachForTenant: async () => ({
    organizationWide: true,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  }),
};

export function buildPrismaTowDriverService(client: PrismaClient): TowDriverService {
  const repository = new RlsPrismaTowDriverRepository(client);
  const scopeReader: TowDriverScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F10b wire
  const resolveUser = buildPrismaUserResolver(client);
  const resolveVehicleSupplier = buildPrismaVehicleSupplierResolver(client);
  const resolveYard = buildPrismaYardResolver(client);
  return new TowDriverService(repository, resolveUser, resolveVehicleSupplier, resolveYard, scopeReader, new RlsYardBranchReader(client));
}

export function createMemoryTowDriverService(): TowDriverService {
  return new TowDriverService(new InMemoryTowDriverRepository(), undefined, undefined, undefined, memoryOrganizationScopeReader);
}
let defaultServicePromise: Promise<TowDriverService> | undefined = undefined;

export function createDefaultTowDriverService(): Promise<TowDriverService> {
  if (!defaultServicePromise) {
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      defaultServicePromise = createPrismaTowDriverService();
    } else {
      defaultServicePromise = Promise.resolve(createMemoryTowDriverService());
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

function buildPrismaUserResolver(client: PrismaClient): UserResolver {
  return async (tenantId, userId) => {
    const row = await withTenantRls(client, tenantId, (tx) =>
      tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId },
        select: { id: true, name: true, status: true },
      }),
    );
    return row ? { id: row.id, name: row.name, status: row.status } : undefined;
  };
}

export function buildPrismaVehicleSupplierResolver(client: PrismaClient): VehicleSupplierResolver {
  return async (tenantId, vehicleId, actorUserId, outer) => {
    const actor = { tenantId, userId: actorUserId };
    const read = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`
        SELECT id FROM provider_vehicles
        WHERE tenant_id = ${tenantId}::uuid AND id = ${vehicleId}::uuid
        FOR SHARE`;
      const reach = await readEffectiveReachInTx(tx, actor);
      const readable = await resolveReadableBranchResourceScope(reach, yardBranchReaderInTx(tx), tenantId);
      return (await new PrismaProviderVehicleRepository(tx).findVisibleById(actor, vehicleId, reach, readable))?.supplierId;
    };
    return outer ? read(outer) : withTenantRls(client, tenantId, read);
  };
}

function buildPrismaYardResolver(client: PrismaClient): YardResolver {
  return async (tenantId, yardId, actorUserId, outer) => {
    const check = async (tx: Prisma.TransactionClient) => {
      const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { id: true } });
      if (!yard) return false;
      const reach = await readEffectiveReachInTx(tx, { tenantId, userId: actorUserId });
      return reach.organizationWide || reach.yardIds.has(yardId);
    };
    return outer ? check(outer) : withTenantRls(client, tenantId, check);
  };
}

async function createPrismaTowDriverService(): Promise<TowDriverService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaTowDriverService(prisma);
}
