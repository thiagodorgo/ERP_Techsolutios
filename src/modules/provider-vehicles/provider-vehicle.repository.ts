import { randomUUID } from "node:crypto";

import type {
  ProviderVehicle,
  CreateProviderVehicleInput,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
  ProviderVehicleKind,
} from "./provider-vehicle.types.js";
import { ProviderVehicleError } from "./provider-vehicle.types.js";

export interface ProviderVehicleRepository {
  create(input: CreateProviderVehicleInput): Promise<ProviderVehicle>;
  list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult>;
  findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined>;
  findByPlate(tenantId: string, supplierId: string, plate: string): Promise<ProviderVehicle[]>;
  update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined>;
  reset?(): void;
}

export class InMemoryProviderVehicleRepository implements ProviderVehicleRepository {
  private readonly vehicles = new Map<string, ProviderVehicle>();

  async create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    if (input.supplierId) {
      const duplicates = await this.findByPlate(input.tenantId, input.supplierId, input.plate);
      const activeDuplicate = duplicates.find((v) => v.isActive);
      if (activeDuplicate) {
        throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
      }
    }

    const now = new Date();
    const vehicle: ProviderVehicle = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.vehicles.set(vehicle.id, vehicle);
    return vehicle;
  }

  async list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    const filtered = this.sorted()
      .filter((v) => v.tenantId === input.tenantId)
      .filter((v) => input.supplierId === undefined || v.supplierId === input.supplierId)
      .filter((v) => input.isActive === undefined || v.isActive === input.isActive)
      .filter((v) => input.kind === undefined || v.kind === input.kind)
      .filter((v) => matchesSearch(v, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const vehicle = this.vehicles.get(vehicleId);
    return vehicle?.tenantId === tenantId ? vehicle : undefined;
  }

  async findByPlate(tenantId: string, supplierId: string, plate: string): Promise<ProviderVehicle[]> {
    return [...this.vehicles.values()].filter(
      (v) => v.tenantId === tenantId && v.supplierId === supplierId && v.plate === plate,
    );
  }

  async update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    const current = await this.findById(input.tenantId, input.vehicleId);
    if (!current) return undefined;

    if (input.plate !== undefined && input.supplierId !== undefined) {
      const supplierId = input.supplierId ?? current.supplierId;
      if (supplierId) {
        const duplicates = await this.findByPlate(input.tenantId, supplierId, input.plate);
        const activeDuplicate = duplicates.find((v) => v.isActive && v.id !== input.vehicleId);
        if (activeDuplicate) {
          throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
        }
      }
    }

    const updated: ProviderVehicle = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.vehicles.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.vehicles.clear();
  }

  private sorted(): ProviderVehicle[] {
    return [...this.vehicles.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(vehicle: ProviderVehicle, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [vehicle.plate, vehicle.kind]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
