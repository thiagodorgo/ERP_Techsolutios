import { env } from "../../config/env.js";
import {
  InMemoryVehicleRepository,
  type VehicleRepository,
} from "./vehicle.repository.js";
import type {
  Vehicle,
  VehicleActorContext,
  ListVehiclesInput,
  ListVehiclesResult,
  UpdateVehicleInput,
} from "./vehicle.types.js";
import { VehicleError } from "./vehicle.types.js";
import {
  assertNonEmptyString,
  parseLimit,
  parseOffset,
  parseOptionalNotes,
  parseOptionalSearch,
  parseOptionalStatus,
  parseOptionalType,
  parseOptionalYear,
  parsePlate,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./vehicle.validators.js";

type RawRecord = Record<string, unknown>;

export class VehicleService {
  constructor(private readonly repository: VehicleRepository) {}

  async list(actor: VehicleActorContext, query: RawRecord, options?: { readonly orderBy?: "plate" }): Promise<ListVehiclesResult> {
    const input: ListVehiclesInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
      orderBy: options?.orderBy,
    };

    return this.repository.listVisible(actor, input);
  }

  async create(actor: VehicleActorContext, body: RawRecord): Promise<Vehicle> {
    const plate = parsePlate(body.plate);
    const model = assertNonEmptyString(body.model, "model");
    const requestedYard = body.base_yard_id ?? body.baseYardId;
    if (isBlank(requestedYard)) throw baseYardRequired();
    const baseYardId = parseRequiredUuid(requestedYard, "baseYardId");
    if (!(await this.repository.canUseYard(actor, baseYardId, true))) throw baseYardNotFound();

    const vehicle = await this.repository.create({
      tenantId: actor.tenantId,
      plate,
      model,
      baseYardId,
      type: parseOptionalType(body.type),
      year: parseOptionalYear(body.year),
      status: parseOptionalStatus(body.status) ?? "active",
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });

    return vehicle;
  }

  async get(actor: VehicleActorContext, vehicleId: string): Promise<Vehicle> {
    const vehicle = await this.repository.findById(actor.tenantId, parseRequiredUuid(vehicleId, "vehicleId"));

    if (!vehicle) {
      throw new VehicleError(404, "VEHICLE_NOT_FOUND", "not_found", "Vehicle was not found.");
    }

    return vehicle;
  }

  /** Leitura com o recorte por pátio de base: rotas de `/vehicles`, manutenção, multa e avaria. Quem só valida a referência usa `get`. */
  async getVisible(actor: VehicleActorContext, vehicleId: string): Promise<Vehicle> {
    const vehicle = await this.repository.findVisibleById(actor, parseRequiredUuid(vehicleId, "vehicleId"));

    if (!vehicle) {
      throw vehicleNotFound();
    }

    return vehicle;
  }

  async update(actor: VehicleActorContext, vehicleId: string, body: RawRecord): Promise<Vehicle> {
    await this.getVisible(actor, vehicleId);
    // Ausente não mexe na base gravada; a viatura que ainda não tem base só é editada com a base informada.
    const sentYard = body.base_yard_id !== undefined || body.baseYardId !== undefined;
    const requestedYard = body.base_yard_id ?? body.baseYardId;
    const clearsYard = sentYard && isBlank(requestedYard);
    const baseYardId = sentYard && !clearsYard ? parseRequiredUuid(requestedYard, "baseYardId") : undefined;
    const input: UpdateVehicleInput = {
      tenantId: actor.tenantId,
      vehicleId: parseRequiredUuid(vehicleId, "vehicleId"),
      plate: body.plate === undefined ? undefined : parsePlate(body.plate),
      model: body.model === undefined ? undefined : assertNonEmptyString(body.model, "model"),
      type: parseOptionalType(body.type),
      year: parseOptionalYear(body.year),
      status: parseOptionalStatus(body.status),
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      baseYardId,
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(input, async (current, canUseYard) => {
      if (current.baseYardId && !(await canUseYard(current.baseYardId))) throw vehicleNotFound();
      if (clearsYard || !(baseYardId ?? current.baseYardId)) throw baseYardRequired();
      if (baseYardId && baseYardId !== current.baseYardId && !(await canUseYard(baseYardId, true))) throw baseYardNotFound();
    });

    if (!updated) {
      throw vehicleNotFound();
    }

    return updated;
  }
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function vehicleNotFound(): VehicleError {
  return new VehicleError(404, "VEHICLE_NOT_FOUND", "not_found", "Vehicle was not found.");
}

function baseYardRequired(): VehicleError {
  return new VehicleError(422, "VEHICLE_BASE_YARD_REQUIRED", "base_yard_required", "base_yard_id is required.");
}

function baseYardNotFound(): VehicleError {
  return new VehicleError(404, "VEHICLE_BASE_YARD_NOT_FOUND", "base_yard_not_found", "Yard was not found or is outside the actor's reach.");
}

const memoryRepository = new InMemoryVehicleRepository();
let defaultServicePromise: Promise<VehicleService> | undefined;

export function createMemoryVehicleService(): VehicleService {
  return new VehicleService(memoryRepository);
}

export function getMemoryVehicleRepositoryForTests(): InMemoryVehicleRepository {
  return memoryRepository;
}

export async function createDefaultVehicleService(): Promise<VehicleService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryVehicleService();
  }

  defaultServicePromise ??= createPrismaVehicleService();

  return defaultServicePromise;
}

export function resetVehicleRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaVehicleService(): Promise<VehicleService> {
  const { createPrismaVehicleRepository } = await import("./vehicle-prisma.repository.js");
  const repository = await createPrismaVehicleRepository();

  return new VehicleService(repository);
}

/** A viatura existe na organização e está no alcance de quem pede? Só a recusa do cadastro vira `false`; outro erro propaga. */
export async function isVehicleWithinReach(actor: VehicleActorContext, vehicleId: string): Promise<boolean> {
  try {
    await (await createDefaultVehicleService()).getVisible(actor, vehicleId);
    return true;
  } catch (error) {
    if (error instanceof VehicleError) return false;
    throw error;
  }
}
