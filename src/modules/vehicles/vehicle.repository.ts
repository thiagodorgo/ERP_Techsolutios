import { randomUUID } from "node:crypto";

import type {
  Vehicle,
  CreateVehicleInput,
  ListVehiclesInput,
  ListVehiclesResult,
  UpdateVehicleInput,
  VehicleReader,
} from "./vehicle.types.js";
import { VehicleError } from "./vehicle.types.js";
import { startOfNextBusinessDay } from "./vehicle-base-yard-history.js";

/** Conferência na própria gravação: recebe a viatura atual (travada) e a pergunta "este pátio cabe no alcance?". */
export type VehicleWriteCheck = (current: Vehicle, canUseYard: (yardId: string, requireActive?: boolean) => Promise<boolean>) => Promise<void>;

export interface VehicleRepository {
  create(input: CreateVehicleInput): Promise<Vehicle>;
  list(input: ListVehiclesInput): Promise<ListVehiclesResult>;
  findById(tenantId: string, vehicleId: string): Promise<Vehicle | undefined>;
  update(input: UpdateVehicleInput, check?: VehicleWriteCheck): Promise<Vehicle | undefined>;
  // Recorte por pátio de base: só as rotas de `/vehicles` usam. `list` e `findById` seguem inteiros para os demais módulos.
  listVisible(reader: VehicleReader, input: ListVehiclesInput): Promise<ListVehiclesResult>;
  findVisibleById(reader: VehicleReader, vehicleId: string): Promise<Vehicle | undefined>;
  canUseYard(reader: VehicleReader, yardId: string, requireActive?: boolean): Promise<boolean>;
  reset?(): void;
}

export class InMemoryVehicleRepository implements VehicleRepository {
  private readonly vehicles = new Map<string, Vehicle>();
  // B-FROTA-INTERLIGADA F3 — o mesmo histórico que o gatilho grava no banco.
  private readonly baseYards = new Map<string, Array<{ readonly yardId?: string; readonly effectiveAt: number }>>();

  async create(input: CreateVehicleInput): Promise<Vehicle> {
    if (this.hasPlate(input.tenantId, input.plate)) {
      throw new VehicleError(409, "VEHICLE_CONFLICT", "duplicate_plate", "A vehicle with this plate already exists.");
    }

    const now = new Date();
    const vehicle: Vehicle = {
      ...input,
      id: randomUUID(),
      status: input.status || "active",
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.vehicles.set(vehicle.id, vehicle);
    if (vehicle.baseYardId) this.recordBaseYard(vehicle);

    return vehicle;
  }

  async list(input: ListVehiclesInput): Promise<ListVehiclesResult> {
    const filtered = this.sortedVehicles()
      .filter((vehicle) => vehicle.tenantId === input.tenantId)
      .filter((vehicle) => input.isActive === undefined || vehicle.isActive === input.isActive)
      .filter((vehicle) => matchesSearch(vehicle, input.search));

    if (input.orderBy === "plate") filtered.sort((left, right) => left.plate < right.plate ? -1 : left.plate > right.plate ? 1 : 0);

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, vehicleId: string): Promise<Vehicle | undefined> {
    const vehicle = this.vehicles.get(vehicleId);
    return vehicle?.tenantId === tenantId ? vehicle : undefined;
  }

  // Em memória não há pátios nem alcance por pátio: a leitura visível é a própria leitura.
  listVisible(_reader: VehicleReader, input: ListVehiclesInput): Promise<ListVehiclesResult> {
    return this.list(input);
  }

  findVisibleById(reader: VehicleReader, vehicleId: string): Promise<Vehicle | undefined> {
    return this.findById(reader.tenantId, vehicleId);
  }

  async canUseYard(_reader: VehicleReader, _yardId: string): Promise<boolean> {
    return true;
  }

  async update(input: UpdateVehicleInput, check?: VehicleWriteCheck): Promise<Vehicle | undefined> {
    const current = await this.findById(input.tenantId, input.vehicleId);
    if (!current) return undefined;
    await check?.(current, (yardId) => this.canUseYard({ tenantId: input.tenantId, userId: input.updatedBy ?? "" }, yardId));

    const updated: Vehicle = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.vehicles.set(updated.id, updated);
    if ((updated.baseYardId ?? undefined) !== (current.baseYardId ?? undefined)) this.recordBaseYard(updated);

    return updated;
  }

  async baseYardOn(tenantId: string, vehicleId: string, day: Date): Promise<string | undefined> {
    if (this.vehicles.get(vehicleId)?.tenantId !== tenantId) return undefined;
    const limit = startOfNextBusinessDay(day).getTime();
    return this.baseYards.get(vehicleId)?.filter(({ effectiveAt }) => effectiveAt < limit).at(-1)?.yardId;
  }

  reset(): void {
    this.vehicles.clear();
    this.baseYards.clear();
  }

  private recordBaseYard(vehicle: Vehicle): void {
    this.baseYards.set(vehicle.id, [
      ...(this.baseYards.get(vehicle.id) ?? []),
      { yardId: vehicle.baseYardId ?? undefined, effectiveAt: vehicle.updatedAt.getTime() },
    ]);
  }

  private hasPlate(tenantId: string, plate: string): boolean {
    return [...this.vehicles.values()].some(
      (vehicle) => vehicle.tenantId === tenantId && vehicle.plate === plate,
    );
  }

  private sortedVehicles(): Vehicle[] {
    return [...this.vehicles.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(vehicle: Vehicle, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();

  return [vehicle.plate, vehicle.model, vehicle.type]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
