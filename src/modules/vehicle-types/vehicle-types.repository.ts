import { randomUUID } from "node:crypto";

import type {
  VehicleType,
  CreateVehicleTypeInput,
  ListVehicleTypeInput,
  ListVehicleTypeResult,
  UpdateVehicleTypeInput,
} from "./vehicle-types.types.js";
import { VehicleTypeError } from "./vehicle-types.types.js";

export interface VehicleTypeRepository {
  findActiveByName(tenantId: string, name: string): Promise<VehicleType | undefined>;
  create(input: CreateVehicleTypeInput): Promise<VehicleType>;
  list(input: ListVehicleTypeInput): Promise<ListVehicleTypeResult>;
  findById(tenantId: string, vehicleTypeId: string): Promise<VehicleType | undefined>;
  update(input: UpdateVehicleTypeInput): Promise<VehicleType | undefined>;
  reset?(): void;
}

export class InMemoryVehicleTypeRepository implements VehicleTypeRepository {
  private readonly vehicleTypes = new Map<string, VehicleType>();

  async findActiveByName(tenantId: string, name: string): Promise<VehicleType | undefined> {
    return [...this.vehicleTypes.values()].find((item) => item.tenantId === tenantId && item.name === name && item.isActive);
  }

  async create(input: CreateVehicleTypeInput): Promise<VehicleType> {
    if (input.isActive !== false && this.hasName(input.tenantId, input.name)) {
      throw new VehicleTypeError(409, "VEHICLE_TYPE_CONFLICT", "vehicle_type_name_exists", "A vehicle type with this name already exists.");
    }

    const now = new Date();
    const vehicleType: VehicleType = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.vehicleTypes.set(vehicleType.id, vehicleType);
    return vehicleType;
  }

  async list(input: ListVehicleTypeInput): Promise<ListVehicleTypeResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => input.category === undefined || item.category === input.category)
      .filter((item) => matchesSearch(item, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, vehicleTypeId: string): Promise<VehicleType | undefined> {
    const vehicleType = this.vehicleTypes.get(vehicleTypeId);
    return vehicleType?.tenantId === tenantId ? vehicleType : undefined;
  }

  async update(input: UpdateVehicleTypeInput): Promise<VehicleType | undefined> {
    const current = await this.findById(input.tenantId, input.vehicleTypeId);
    if (!current) return undefined;

    if ((input.isActive ?? current.isActive) && [...this.vehicleTypes.values()].some((item) => item.id !== current.id && item.tenantId === input.tenantId && item.name === (input.name ?? current.name) && item.isActive)) {
      throw new VehicleTypeError(409, "VEHICLE_TYPE_CONFLICT", "vehicle_type_name_exists", "A vehicle type with this name already exists.");
    }

    const updated: VehicleType = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.vehicleTypes.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.vehicleTypes.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.vehicleTypes.values()].some((item) => item.tenantId === tenantId && item.name === name && item.isActive);
  }

  private sorted(): VehicleType[] {
    return [...this.vehicleTypes.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(item: VehicleType, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [item.name, item.description]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}