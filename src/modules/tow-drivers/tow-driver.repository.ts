import { randomUUID } from "node:crypto";

import type {
  TowDriver,
  CreateTowDriverInput,
  ListTowDriverInput,
  ListTowDriverResult,
  UpdateTowDriverInput,
  LinkUserToTowDriverInput,
} from "./tow-driver.types.js";
import { TowDriverError } from "./tow-driver.types.js";

export interface TowDriverRepository {
  create(input: CreateTowDriverInput): Promise<TowDriver>;
  list(input: ListTowDriverInput): Promise<ListTowDriverResult>;
  findById(tenantId: string, driverId: string): Promise<TowDriver | undefined>;
  findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined>;
  linkUserToDriver(input: LinkUserToTowDriverInput): Promise<TowDriver>;
  update(input: UpdateTowDriverInput): Promise<TowDriver | undefined>;
  reset?(): void;
}

export class InMemoryTowDriverRepository implements TowDriverRepository {
  private readonly drivers = new Map<string, TowDriver>();

  async create(input: CreateTowDriverInput): Promise<TowDriver> {
    const now = new Date();
    const driver: TowDriver = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.drivers.set(driver.id, driver);
    return driver;
  }

  async list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    const filtered = this.sorted()
      .filter((d) => d.tenantId === input.tenantId)
      .filter((d) => input.supplierId === undefined || d.supplierId === input.supplierId)
      .filter((d) => input.isActive === undefined || d.isActive === input.isActive)
      .filter((d) => matchesSearch(d, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    const driver = this.drivers.get(driverId);
    return driver?.tenantId === tenantId ? driver : undefined;
  }

  async findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    for (const driver of this.drivers.values()) {
      if (driver.tenantId === tenantId && driver.userId === userId && driver.isActive) {
        return driver;
      }
    }
    return undefined;
  }

  async linkUserToDriver(input: LinkUserToTowDriverInput): Promise<TowDriver> {
    // Check for existing active driver with same user (unique partial)
    const existing = await this.findByUserId(input.tenantId, input.userId);
    if (existing) {
      // Idempotent: return existing if same supplier
      if (existing.supplierId === input.supplierId) {
        return existing;
      }
      throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
    }

    const now = new Date();
    const driver: TowDriver = {
      id: randomUUID(),
      tenantId: input.tenantId,
      userId: input.userId,
      supplierId: input.supplierId,
      usualVehicleId: input.usualVehicleId,
      isActive: true,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };

    this.drivers.set(driver.id, driver);
    return driver;
  }

  async update(input: UpdateTowDriverInput): Promise<TowDriver | undefined> {
    const current = await this.findById(input.tenantId, input.driverId);
    if (!current) return undefined;

    const updated: TowDriver = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.drivers.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.drivers.clear();
  }

  private sorted(): TowDriver[] {
    return [...this.drivers.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(driver: TowDriver, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [driver.fullName]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
