import { env } from "../../config/env.js";
import {
  InMemoryProviderVehicleRepository,
  type ProviderVehicleRepository,
} from "./provider-vehicle.repository.js";
import type {
  ProviderVehicle,
  ProviderVehicleActorContext,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
} from "./provider-vehicle.types.js";
import { ProviderVehicleError } from "./provider-vehicle.types.js";
import {
  parseKind,
  parseLimit,
  parseOffset,
  parseOptionalAuthorizedUntil,
  parseOptionalSearch,
  parseOptionalUuid,
  parsePlate,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./provider-vehicle.validators.js";

type RawRecord = Record<string, unknown>;

export class ProviderVehicleService {
  constructor(private readonly repository: ProviderVehicleRepository) {}

  async list(actor: ProviderVehicleActorContext, query: RawRecord): Promise<ListProviderVehicleResult> {
    const input: ListProviderVehicleInput = {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      supplierId: parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      kind: query.kind !== undefined && query.kind !== "" ? parseKind(query.kind) : undefined,
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: ProviderVehicleActorContext, body: RawRecord): Promise<ProviderVehicle> {
    return this.repository.create({
      tenantId: actor.tenantId,
      plate: parsePlate(body.plate),
      kind: parseKind(body.kind),
      supplierId: parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId"),
      branchId: parseOptionalUuid(body.branch_id ?? body.branchId, "branchId"),
      authorizedUntil: parseOptionalAuthorizedUntil(body.authorized_until ?? body.authorizedUntil),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: ProviderVehicleActorContext, vehicleId: string): Promise<ProviderVehicle> {
    const vehicle = await this.repository.findVisibleById({ tenantId: actor.tenantId, userId: actor.userId }, parseRequiredUuid(vehicleId, "vehicleId"));
    if (!vehicle) {
      throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
    }
    return vehicle;
  }

  async update(actor: ProviderVehicleActorContext, vehicleId: string, body: RawRecord): Promise<ProviderVehicle> {
    const existing = await this.get(actor, parseRequiredUuid(vehicleId, "vehicleId"));

    const input: UpdateProviderVehicleInput = {
      tenantId: actor.tenantId,
      vehicleId: existing.id,
      plate: body.plate !== undefined ? parsePlate(body.plate) : undefined,
      kind: body.kind !== undefined ? parseKind(body.kind) : undefined,
      supplierId: body.supplier_id !== undefined || body.supplierId !== undefined
        ? parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId")
        : undefined,
      branchId: body.branch_id !== undefined || body.branchId !== undefined
        ? parseOptionalUuid(body.branch_id ?? body.branchId, "branchId")
        : undefined,
      authorizedUntil: body.authorized_until !== undefined || body.authorizedUntil !== undefined
        ? parseOptionalAuthorizedUntil(body.authorized_until ?? body.authorizedUntil)
        : undefined,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };

    const updated = await this.repository.update(input);
    if (!updated) {
      throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
    }
    return updated;
  }
}


export function createMemoryProviderVehicleService(): ProviderVehicleService {
  return new ProviderVehicleService(new InMemoryProviderVehicleRepository());
}
let defaultServicePromise: Promise<ProviderVehicleService> | undefined = undefined;

export function createDefaultProviderVehicleService(): Promise<ProviderVehicleService> {
  if (!defaultServicePromise) {
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      defaultServicePromise = createPrismaProviderVehicleService();
    } else {
      defaultServicePromise = Promise.resolve(new ProviderVehicleService(new InMemoryProviderVehicleRepository()));
    }
  }
  return defaultServicePromise;
}

export function resetDefaultProviderVehicleService(): void {
  defaultServicePromise = undefined;
}

async function createPrismaProviderVehicleService(): Promise<ProviderVehicleService> {
  const { createPrismaProviderVehicleRepository } = await import("./provider-vehicle-prisma.repository.js");
  const repository = await createPrismaProviderVehicleRepository();
  return new ProviderVehicleService(repository);
}
