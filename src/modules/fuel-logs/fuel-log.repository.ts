import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import { deriveCompetencia } from "../../config/business-time.js";
import { sortChronologically } from "./fuel-log.efficiency.js";
import { FUEL_TYPE_LABELS } from "./fuel-log.types.js";
import type {
  CreateFuelLogInput,
  FuelLog,
  FuelLogFilters,
  FuelLogSummary,
  FuelLogTotals,
  FuelPaymentMode,
  ListFuelLogsInput,
  ListFuelLogsResult,
  UpdateFuelLogInput,
} from "./fuel-log.types.js";

export interface FuelLogRepository {
  create(input: CreateFuelLogInput): Promise<FuelLog>;
  list(input: ListFuelLogsInput): Promise<ListFuelLogsResult>;
  summarize(input: FuelLogFilters): Promise<FuelLogSummary>;
  /** Com `visibleTo`, o abastecimento fora do alcance da pessoa responde como inexistente. Em memória não há alcance. */
  findById(tenantId: string, fuelLogId: string, visibleTo?: string): Promise<FuelLog | undefined>;
  findByIdForUpdate(tenantId: string, fuelLogId: string): Promise<FuelLog | undefined>;
  update(input: UpdateFuelLogInput): Promise<FuelLog | undefined>;
  /** R1.2 — highest odometer already recorded for a vehicle (all logs, active or not). */
  maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined>;
  /** R1.1 — the vehicle's full history (active or not), ordered chronologically ascending. */
  listByVehicleAscending(tenantId: string, vehicleId: string): Promise<FuelLog[]>;
  reset?(): void;
}

/**
 * Ω4C busca lateral — nomes que não moram na tabela `fuel_logs` mas entram na busca da lista
 * (placa/modelo da viatura, nome do fornecedor). Só o serviço sabe resolver isso (em memória,
 * pelos singletons dos módulos vehicles/suppliers); sem resolver, a busca segue com os campos
 * próprios do registro (station/notes/tipo).
 */
export type FuelLogSearchNameResolver = {
  readonly vehicleName?: (tenantId: string, vehicleId: string) => Promise<string | undefined>;
  readonly supplierName?: (tenantId: string, supplierId: string) => Promise<string | undefined>;
};

export class InMemoryFuelLogRepository implements FuelLogRepository {
  private readonly fuelLogs = new Map<string, FuelLog>();

  constructor(private readonly searchNames: FuelLogSearchNameResolver = {}) {}

  async create(input: CreateFuelLogInput): Promise<FuelLog> {
    const now = new Date();
    const { id, ...rest } = input;
    const fuelLog: FuelLog = {
      ...rest,
      // Ω4C PR-08b — usa o id PRÉ-GERADO quando informado; senão gera aqui.
      id: id ?? randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.fuelLogs.set(fuelLog.id, fuelLog);

    return fuelLog;
  }

  async list(input: ListFuelLogsInput): Promise<ListFuelLogsResult> {
    const filtered = (await this.filteredFuelLogs(input)).sort((left, right) => {
      const byFueledAt = right.fueledAt.getTime() - left.fueledAt.getTime();
      return byFueledAt || right.createdAt.getTime() - left.createdAt.getTime();
    });

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async summarize(input: FuelLogFilters): Promise<FuelLogSummary> {
    return summarizeFuelLogs((await this.filteredFuelLogs(input)).map((log) => ({
      ...log,
      // The database stores both numeric columns with six decimal places.
      totalValue: new Prisma.Decimal(log.totalValue).toDecimalPlaces(6),
      liters: new Prisma.Decimal(log.liters).toDecimalPlaces(6),
    })));
  }

  private async filteredFuelLogs(input: FuelLogFilters): Promise<FuelLog[]> {
    const rows = [...this.fuelLogs.values()]
      .filter((fuelLog) => fuelLog.tenantId === input.tenantId)
      .filter((fuelLog) => input.clientActionId === undefined || fuelLog.clientActionId === input.clientActionId)
      .filter((fuelLog) => input.vehicleId === undefined || fuelLog.vehicleId === input.vehicleId)
      .filter((fuelLog) => input.station === undefined || fuelLog.station === input.station)
      .filter((fuelLog) => input.paymentMode === undefined || (fuelLog.paymentMode ?? "not_informed") === input.paymentMode)
      .filter((fuelLog) => input.isActive === undefined || fuelLog.isActive === input.isActive)
      .filter((fuelLog) => input.from === undefined || fuelLog.fueledAt.getTime() >= input.from.getTime())
      .filter((fuelLog) => input.to === undefined || fuelLog.fueledAt.getTime() <= input.to.getTime());

    if (!input.search) return rows;

    const matches: FuelLog[] = [];
    for (const fuelLog of rows) {
      if (await matchesSearch(fuelLog, input.search, this.searchNames)) matches.push(fuelLog);
    }
    return matches;
  }

  async findById(tenantId: string, fuelLogId: string): Promise<FuelLog | undefined> {
    const fuelLog = this.fuelLogs.get(fuelLogId);
    return fuelLog?.tenantId === tenantId ? fuelLog : undefined;
  }

  async findByIdForUpdate(tenantId: string, fuelLogId: string): Promise<FuelLog | undefined> {
    return this.findById(tenantId, fuelLogId);
  }

  async update(input: UpdateFuelLogInput): Promise<FuelLog | undefined> {
    const current = await this.findById(input.tenantId, input.fuelLogId);
    if (!current) return undefined;

    // supplierId/stockItemId são tratados à parte: `null` limpa, `undefined` mantém o valor atual.
    const { supplierId, stockItemId, fleetCardId, ...rest } = input;
    const updated: FuelLog = {
      ...current,
      ...definedFields(rest),
      ...(supplierId !== undefined ? { supplierId: supplierId ?? undefined } : {}),
      ...(stockItemId !== undefined ? { stockItemId: stockItemId ?? undefined } : {}),
      ...(fleetCardId !== undefined ? { fleetCardId: fleetCardId ?? undefined } : {}),
      updatedAt: new Date(),
    };
    this.fuelLogs.set(updated.id, updated);

    return updated;
  }

  async maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined> {
    const odometers = this.vehicleLogs(tenantId, vehicleId)
      .filter((fuelLog) => fuelLog.isActive || fuelLog.paymentMode !== "expense_report")
      .map((fuelLog) => fuelLog.odometer);

    return odometers.length > 0 ? Math.max(...odometers) : undefined;
  }

  async listByVehicleAscending(tenantId: string, vehicleId: string): Promise<FuelLog[]> {
    return sortChronologically(this.vehicleLogs(tenantId, vehicleId));
  }

  restoreOneForUow(tenantId: string, fuelLogId: string, before: FuelLog | undefined): void {
    if (before?.tenantId === tenantId) this.fuelLogs.set(fuelLogId, before);
    else if (this.fuelLogs.get(fuelLogId)?.tenantId === tenantId) this.fuelLogs.delete(fuelLogId);
  }

  reset(): void {
    this.fuelLogs.clear();
  }

  private vehicleLogs(tenantId: string, vehicleId: string): FuelLog[] {
    return [...this.fuelLogs.values()].filter(
      (fuelLog) => fuelLog.tenantId === tenantId && fuelLog.vehicleId === vehicleId,
    );
  }
}

type FuelLogSubtotal = Pick<FuelLog, "fueledAt" | "vehicleId" | "station" | "paymentMode"> & {
  readonly totalValue: Prisma.Decimal;
  readonly liters: Prisma.Decimal;
};

type Amounts = {
  cents: Prisma.Decimal;
  liters: Prisma.Decimal;
};

export function summarizeFuelLogs(rows: Iterable<FuelLogSubtotal>): FuelLogSummary {
  const total = zeroAmounts();
  const months = new Map<string, Amounts>();
  const vehicles = new Map<string, Amounts>();
  const stations = new Map<string | null, Amounts>();
  const paymentModes = new Map<FuelPaymentMode, Amounts>();

  for (const row of rows) {
    const cents = row.totalValue.times(100);
    addAmounts(total, cents, row.liters);
    addGroup(months, deriveCompetencia(row.fueledAt), cents, row.liters);
    addGroup(vehicles, row.vehicleId, cents, row.liters);
    addGroup(stations, row.station ?? null, cents, row.liters);
    addGroup(paymentModes, row.paymentMode ?? "not_informed", cents, row.liters);
  }

  return {
    ...toTotals(total),
    byMonth: totalsByGroup(months, (month) => ({ month })),
    byVehicle: totalsByGroup(vehicles, (vehicleId) => ({ vehicleId })),
    byStation: totalsByGroup(stations, (station) => ({ station })),
    byPaymentMode: totalsByGroup(paymentModes, (paymentMode) => ({ paymentMode })),
  };
}

function zeroAmounts(): Amounts {
  return { cents: new Prisma.Decimal(0), liters: new Prisma.Decimal(0) };
}

function addAmounts(total: Amounts, cents: Prisma.Decimal, liters: Prisma.Decimal): void {
  total.cents = total.cents.plus(cents);
  total.liters = total.liters.plus(liters);
}

function addGroup<K>(groups: Map<K, Amounts>, key: K, cents: Prisma.Decimal, liters: Prisma.Decimal): void {
  const total = groups.get(key) ?? zeroAmounts();
  addAmounts(total, cents, liters);
  groups.set(key, total);
}

function toTotals(total: Amounts): FuelLogTotals {
  return {
    totalValueCents: total.cents.toDecimalPlaces(0).toNumber(),
    liters: total.liters.toNumber(),
    averagePricePerLiter: total.liters.isZero()
      ? null
      : total.cents.div(100).div(total.liters).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber(),
  };
}

function totalsByGroup<K extends string | null, T>(
  groups: Map<K, Amounts>,
  identify: (key: K) => T,
): (FuelLogTotals & T)[] {
  return [...groups]
    .sort(([left], [right]) => {
      if (left === right) return 0;
      if (left === null) return -1;
      if (right === null) return 1;
      return left < right ? -1 : 1;
    })
    .map(([key, total]) => ({ ...identify(key), ...toTotals(total) }));
}

async function matchesSearch(
  fuelLog: FuelLog,
  search: string | undefined,
  names?: FuelLogSearchNameResolver,
): Promise<boolean> {
  if (!search) return true;
  const normalized = search.toLowerCase();

  const fields: (string | undefined)[] = [fuelLog.station, fuelLog.notes, fuelLog.fuelType, FUEL_TYPE_LABELS[fuelLog.fuelType]];
  if (names?.vehicleName) {
    fields.push(await names.vehicleName(fuelLog.tenantId, fuelLog.vehicleId));
  }
  if (fuelLog.supplierId && names?.supplierName) {
    fields.push(await names.supplierName(fuelLog.tenantId, fuelLog.supplierId));
  }

  return fields
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
