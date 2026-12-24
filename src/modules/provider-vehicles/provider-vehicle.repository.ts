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

    // #1182: a filial vem do pátio, SEMPRE — filial enviada diferente é recusada (não é gravada).
    if (input.branchId !== undefined && input.branchId !== yard.branchId) throw branchYardMismatchError();

    // #1182: placa única por organização — duplicata INATIVA também recusa, com mensagem de reativar.
    const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate);
    if (duplicates.some((v) => v.isActive)) throw duplicatePlateError();
    if (duplicates.length > 0) throw inactiveDuplicatePlateError();

    const now = new Date();
    const vehicle: ProviderVehicle = {
      ...input,
      branchId: yard.branchId,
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

    // Pátio informado precisa existir na organização; a filial vem SEMPRE do pátio (diferente é recusada).
    let derivedBranch: string | undefined;
    if (input.yardId !== undefined) {
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, input.yardId);
      if (!yard) throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "yard_not_found", "Pátio não encontrado nesta organização.");
      if (input.branchId !== undefined && input.branchId !== yard.branchId) throw branchYardMismatchError();
      derivedBranch = yard.branchId;
    } else if (input.branchId !== undefined && current.yardId) {
      // Filial enviada sem pátio: precisa bater com a filial do pátio atual (o legado sem pátio pode completar).
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, current.yardId);
      if (yard && input.branchId !== yard.branchId) throw branchYardMismatchError();
    }

    // Placa única por organização: pré-checagem (o índice único parcial garante a corrida no Prisma).
    if (input.plate !== undefined || input.isActive === true || input.supplierId !== undefined) {
      const targetPlate = input.plate ?? current.plate;
      const duplicates = await this.findByPlateInTenant(input.tenantId, targetPlate);
      const others = duplicates.filter((v) => v.id !== input.vehicleId);
      if (input.plate !== undefined) {
        // Trocar a placa: recusa QUALQUER duplicata (ativa ou inativa).
        if (others.some((v) => v.isActive)) throw duplicatePlateError();
        if (others.length > 0) throw inactiveDuplicatePlateError();
      } else {
        // Reativar/trocar prestador sem trocar placa: só uma ATIVA colide.
        const targetIsActive = input.isActive ?? current.isActive;
        if (targetIsActive && others.some((v) => v.isActive)) throw duplicatePlateError();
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
      branchId: input.yardId !== undefined ? derivedBranch : (input.branchId !== undefined ? input.branchId : latest.branchId),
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

function duplicatePlateError(): ProviderVehicleError {
  return new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "Já existe um reboque com esta placa nesta organização.");
}

function inactiveDuplicatePlateError(): ProviderVehicleError {
  return new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "inactive_plate_duplicate", "Já existe um reboque inativo com esta placa. Reative o reboque existente em vez de cadastrar outro.");
}

function branchYardMismatchError(): ProviderVehicleError {
  return new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "branch_yard_mismatch", "A filial não corresponde ao pátio informado.");
}
