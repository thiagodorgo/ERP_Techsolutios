import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { env } from "../../config/env.js";
import {
  InMemoryVehicleTypeRepository,
  type VehicleTypeRepository,
} from "./vehicle-types.repository.js";
import type {
  VehicleType,
  VehicleTypeActorContext,
  ListVehicleTypeInput,
  ListVehicleTypeResult,
  UpdateVehicleTypeInput,
} from "./vehicle-types.types.js";
import { VehicleTypeError } from "./vehicle-types.types.js";
import {
  parseCategory,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalCategory,
  parseOptionalDescription,
  parseOptionalSearch,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./vehicle-types.validators.js";

type RawRecord = Record<string, unknown>;

export class VehicleTypeService {
  constructor(private readonly repository: VehicleTypeRepository) {}

  async list(actor: VehicleTypeActorContext, query: RawRecord): Promise<ListVehicleTypeResult> {
    const input: ListVehicleTypeInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      category: parseOptionalCategory(query.category),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: VehicleTypeActorContext, body: RawRecord): Promise<VehicleType> {
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const name = parseName(body.name);
    const isActive = readOptionalBoolean(body.is_active ?? body.isActive) ?? true;
    if (isActive && await this.repository.findActiveByName(actor.tenantId, name)) {
      throw new VehicleTypeError(409, "VEHICLE_TYPE_CONFLICT", "vehicle_type_name_exists", "A vehicle type with this name already exists.");
    }
    const category = parseCategory(body.category);
    assertCreationRequirements("vehicleType", { name, category });
    return this.repository.create({
      tenantId: actor.tenantId,
      name,
      category,
      description: parseOptionalDescription(body.description),
      isActive,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: VehicleTypeActorContext, vehicleTypeId: string): Promise<VehicleType> {
    const item = await this.repository.findById(actor.tenantId, parseRequiredUuid(vehicleTypeId, "vehicleTypeId"));
    if (!item) {
      throw new VehicleTypeError(404, "VEHICLE_TYPE_NOT_FOUND", "not_found", "Vehicle type was not found.");
    }
    return item;
  }

  async update(actor: VehicleTypeActorContext, vehicleTypeId: string, body: RawRecord): Promise<VehicleType> {
    const input: UpdateVehicleTypeInput = {
      tenantId: actor.tenantId,
      vehicleTypeId: parseRequiredUuid(vehicleTypeId, "vehicleTypeId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      category: parseOptionalCategory(body.category),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new VehicleTypeError(404, "VEHICLE_TYPE_NOT_FOUND", "not_found", "Vehicle type was not found.");
    }
    return updated;
  }
}

const memoryRepository = new InMemoryVehicleTypeRepository();
let defaultServicePromise: Promise<VehicleTypeService> | undefined;

export function createMemoryVehicleTypeService(): VehicleTypeService {
  return new VehicleTypeService(memoryRepository);
}

export function getMemoryVehicleTypeRepositoryForTests(): InMemoryVehicleTypeRepository {
  return memoryRepository;
}

export async function createDefaultVehicleTypeService(): Promise<VehicleTypeService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryVehicleTypeService();
  }
  defaultServicePromise ??= createPrismaVehicleTypeService();
  return defaultServicePromise;
}

export function resetVehicleTypeRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaVehicleTypeService(): Promise<VehicleTypeService> {
  const { createPrismaVehicleTypeRepository } = await import("./vehicle-types-prisma.repository.js");
  const repository = await createPrismaVehicleTypeRepository();
  return new VehicleTypeService(repository);
}