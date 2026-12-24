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
  findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]>;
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
    const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
    const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, input.yardId);
    if (!yard) throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "yard_not_found", "Pátio não encontrado nesta organização.");

    const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate);
    if (duplicates.some((v) => v.isActive)) {
      throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "Já existe um reboque com esta placa nesta organização.");
    }

    const now = new Date();
    const vehicle: ProviderVehicle = {
      ...input,
      branchId: input.branchId ?? yard.branchId,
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

  async findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]> {
    return [...this.vehicles.values()].filter(
      (v) => v.tenantId === tenantId && v.plate === plate,
    );
  }

  async update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    const current = await this.findById(input.tenantId, input.vehicleId);
    if (!current) return undefined;

    // Pátio informado precisa existir na organização; a filial vem do pátio quando não informada.
    let derivedBranch: string | undefined;
    if (input.yardId !== undefined) {
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, input.yardId);
      if (!yard) throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "yard_not_found", "Pátio não encontrado nesta organização.");
      derivedBranch = yard.branchId;
    }

    // Placa única por organização: pré-checagem da placa ATIVA (o índice único parcial garante a corrida no Prisma).
    if (input.plate !== undefined || input.isActive === true || input.supplierId !== undefined) {
      const targetPlate = input.plate ?? current.plate;
      const targetIsActive = input.isActive ?? current.isActive;
      if (targetIsActive) {
        const duplicates = await this.findByPlateInTenant(input.tenantId, targetPlate);
        const activeDuplicate = duplicates.find((v) => v.isActive && v.id !== input.vehicleId);
        if (activeDuplicate) {
          throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "Já existe um reboque com esta placa nesta organização.");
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
      branchId: input.branchId !== undefined ? input.branchId : (input.yardId !== undefined ? derivedBranch : latest.branchId),
      authorizedUntil: authorizedUntil === undefined ? latest.authorizedUntil : authorizedUntil ?? undefined,
      updatedAt: new Date(),
    };
    this.vehicles.set(updated.id, updated);
    return updated;
  }

  /** Teste (forma do R3): semear reboque LEGADO no arranjo, sem a regra de completude da rota (ex.: sem prestador). */
  seedLegacyForTests(vehicle: {
    readonly tenantId: string;
    readonly plate: string;
    readonly kind: ProviderVehicleKind;
    readonly supplierId?: string;
    readonly yardId?: string;
    readonly branchId?: string;
    readonly authorizedUntil?: Date;
    readonly isActive?: boolean;
  }): ProviderVehicle {
    const now = new Date();
    const id = randomUUID();
    const row: ProviderVehicle = {
      id,
      tenantId: vehicle.tenantId,
      supplierId: vehicle.supplierId,
      yardId: vehicle.yardId,
      branchId: vehicle.branchId,
      plate: vehicle.plate,
      kind: vehicle.kind,
      isActive: vehicle.isActive ?? true,
      authorizedUntil: vehicle.authorizedUntil,
      createdBy: "seed",
      updatedBy: "seed",
      createdAt: now,
      updatedAt: now,
    };
    this.vehicles.set(id, row);
    return row;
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
