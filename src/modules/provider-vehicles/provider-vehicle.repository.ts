import { randomUUID } from "node:crypto";

import { getMemorySupplierRepositoryForTests } from "../suppliers/supplier.service.js";

import type {
  ProviderVehicle,
  CreateProviderVehicleInput,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
  ProviderVehicleKind,
} from "./provider-vehicle.types.js";
import { ProviderVehicleError, authorizationStatusOf } from "./provider-vehicle.types.js";

export interface ProviderVehicleRepository {
  create(input: CreateProviderVehicleInput): Promise<ProviderVehicle>;
  list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult>;
  findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined>;
  // B-LEG-M09-03a-v: detalhe por ator, com a visibilidade do prestador pai (462 §3).
  findVisibleById(actor: ChildActor, vehicleId: string): Promise<ProviderVehicle | undefined>;
  findByPlate(tenantId: string, supplierId: string, plate: string): Promise<ProviderVehicle[]>;
  update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined>;
  reset?(): void;
}

export type ChildActor = { readonly tenantId: string; readonly userId: string };
export type SupplierParentFilterResolver = (actor: ChildActor) => Promise<(supplierId: string | undefined) => boolean>;

// Memória: o filtro do pai vem do cadastro de prestador em memória (mesmo construtor; fail-closed, R4).
const memorySupplierParentFilter: SupplierParentFilterResolver = (actor) =>
  getMemorySupplierRepositoryForTests().childParentFilter(actor);

export class InMemoryProviderVehicleRepository implements ProviderVehicleRepository {
  private readonly vehicles = new Map<string, ProviderVehicle>();

  constructor(private readonly parentFilter: SupplierParentFilterResolver = memorySupplierParentFilter) {}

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
    const parentVisible = await this.parentFilter({ tenantId: input.tenantId, userId: input.actorUserId });
    const filtered = this.sorted()
      .filter((v) => v.tenantId === input.tenantId)
      .filter((v) => parentVisible(v.supplierId))
      .filter((v) => input.supplierId === undefined || v.supplierId === input.supplierId)
      .filter((v) => input.isActive === undefined || v.isActive === input.isActive)
      .filter((v) => input.kind === undefined || v.kind === input.kind)
      .filter((v) => matchesSearch(v, input.search))
      .filter((v) => input.authorization === undefined || authorizationStatusOf(v.authorizedUntil, input.now ?? new Date()) === input.authorization);

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findVisibleById(actor: ChildActor, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const row = await this.findById(actor.tenantId, vehicleId);
    if (!row) return undefined;
    const parentVisible = await this.parentFilter(actor);
    return parentVisible(row.supplierId) ? row : undefined;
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

    // B-LEG-M09-03a (D345.3/D345.4): pré-checagem de placa ATIVA duplicada do mesmo prestador
    // (quando a placa, is_active ou supplier_id mudam e o resultado fica ativo).
    if (input.plate !== undefined || input.isActive === true || input.supplierId !== undefined) {
      const targetPlate = input.plate ?? current.plate;
      const targetSupplierId = input.supplierId !== undefined ? (input.supplierId ?? undefined) : current.supplierId;
      const targetIsActive = input.isActive ?? current.isActive;
      if (targetSupplierId && targetIsActive) {
        const duplicates = await this.findByPlate(input.tenantId, targetSupplierId, targetPlate);
        const activeDuplicate = duplicates.find((v) => v.isActive && v.id !== input.vehicleId);
        if (activeDuplicate) {
          throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "An active vehicle with this plate already exists for this supplier.");
        }
      }
    }

    // Renovação sem atropelar: relê a linha de forma síncrona e compara/grava sem nenhum `await` no meio (atômico em memória).
    const latest = this.vehicles.get(input.vehicleId);
    if (!latest || latest.tenantId !== input.tenantId) return undefined;
    if (input.expectedAuthorizedUntil !== undefined && !sameInstant(latest.authorizedUntil, input.expectedAuthorizedUntil)) {
      return undefined;
    }

    const { authorizedUntil, expectedAuthorizedUntil: _expected, ...rest } = input;
    const updated: ProviderVehicle = {
      ...latest,
      ...definedFields(rest),
      authorizedUntil: authorizedUntil === undefined ? latest.authorizedUntil : authorizedUntil ?? undefined,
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

function sameInstant(left: Date | undefined, right: Date): boolean {
  return left !== undefined && left.getTime() === right.getTime();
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
