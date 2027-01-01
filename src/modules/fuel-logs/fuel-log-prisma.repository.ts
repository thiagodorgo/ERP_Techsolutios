import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { assertExpenseNotWithdrawn } from "../expense-management/withdrawn-expense-effect.js";
import { NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import type {
  CreateFuelLogInput,
  FuelLog,
  FuelLogFilters,
  FuelLogSummary,
  FuelPaymentMode,
  FuelType,
  ListFuelLogsInput,
  ListFuelLogsResult,
  StationType,
  UpdateFuelLogInput,
} from "./fuel-log.types.js";
import { summarizeFuelLogs, type FuelLogRepository } from "./fuel-log.repository.js";
import { FUEL_TYPE_LABELS, FUEL_TYPES, FuelLogError } from "./fuel-log.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaFuelLogRepository implements FuelLogRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFuelLogInput): Promise<FuelLog> {
    const fuelLog = await this.client.fuelLog.create({
      data: {
        // Ω4C PR-08b — id PRÉ-GERADO quando informado; senão o default gen_random_uuid() do banco.
        ...(input.id ? { id: input.id } : {}),
        tenant_id: input.tenantId,
        vehicle_id: input.vehicleId,
        operator_id: input.operatorId ?? null,
        work_order_id: input.workOrderId ?? null,
        fueled_at: input.fueledAt,
        fuel_type: input.fuelType,
        liters: input.liters,
        total_value: input.totalValue,
        odometer: input.odometer,
        station: input.station ?? null,
        station_type: input.stationType,
        payment_mode: input.paymentMode ?? "not_informed",
        payment_due_date: input.paymentDueDate ? new Date(`${input.paymentDueDate}T00:00:00Z`) : null,
        fleet_card_id: input.fleetCardId ?? null,
        supplier_id: input.supplierId ?? null,
        stock_item_id: input.stockItemId ?? null,
        client_action_id: input.clientActionId ?? null,
        client_action_fingerprint: input.clientActionFingerprint ?? null,
        notes: input.notes ?? null,
        is_active: input.isActive ?? true,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });

    return mapFuelLogRecord(fuelLog);
  }

  async list(input: ListFuelLogsInput): Promise<ListFuelLogsResult> {
    const where = await this.visibleWhere(input.tenantId, input.visibleTo, buildWhere(input));
    const [items, total] = await Promise.all([
      this.client.fuelLog.findMany({
        where,
        orderBy: [{ fueled_at: "desc" }, { created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.fuelLog.count({ where }),
    ]);

    return {
      items: items.map(mapFuelLogRecord),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, fuelLogId: string, visibleTo?: string): Promise<FuelLog | undefined> {
    const fuelLog = await this.client.fuelLog.findFirst({
      where: await this.visibleWhere(tenantId, visibleTo, { tenant_id: tenantId, id: fuelLogId }),
    });

    return fuelLog ? mapFuelLogRecord(fuelLog) : undefined;
  }

  /**
   * B-FROTA-INTERLIGADA F3 — cada pátio vê os abastecimentos das suas viaturas, como na lista de viaturas: as do alcance e as
   * ainda sem base. O que a própria pessoa lançou continua à vista dela. `AND`: a busca já traz o seu próprio `OR`.
   */
  private async visibleWhere(tenantId: string, visibleTo: string | undefined, where: Prisma.FuelLogWhereInput): Promise<Prisma.FuelLogWhereInput> {
    if (visibleTo === undefined) return where;
    const person = UUID_RE.test(visibleTo);
    const reach = person ? await readEffectiveReachInTx(this.client as Prisma.TransactionClient, { tenantId, userId: visibleTo }) : NO_FINANCIAL_REACH;
    if (reach.organizationWide) return where;
    return { AND: [where, { OR: [
      { vehicle: { is: { base_yard_id: null } } },
      { vehicle: { is: { base_yard_id: { in: [...reach.yardIds] } } } },
      ...(person ? [{ created_by: visibleTo }] : []),
    ] }] };
  }

  async summarize(input: FuelLogFilters): Promise<FuelLogSummary> {
    const groups = await this.client.fuelLog.groupBy({
      by: ["fueled_at", "vehicle_id", "station", "payment_mode"],
      where: await this.visibleWhere(input.tenantId, input.visibleTo, buildWhere(input)),
      _sum: { total_value: true, liters: true },
    });

    return summarizeFuelLogs(groups.map((group) => ({
      fueledAt: group.fueled_at,
      vehicleId: group.vehicle_id,
      station: group.station ?? undefined,
      paymentMode: group.payment_mode as FuelPaymentMode,
      totalValue: group._sum.total_value!,
      liters: group._sum.liters!,
    })));
  }

  async findByIdForUpdate(tenantId: string, fuelLogId: string): Promise<FuelLog | undefined> {
    await this.client.$queryRaw`SELECT id FROM fuel_logs WHERE tenant_id = ${tenantId}::uuid AND id = ${fuelLogId}::uuid FOR UPDATE`;
    return this.findById(tenantId, fuelLogId);
  }

  async update(input: UpdateFuelLogInput): Promise<FuelLog | undefined> {
    if (input.isActive === true) {
      await assertExpenseNotWithdrawn(this.client, { tenantId: input.tenantId, kind: "fuel_log", id: input.fuelLogId },
        (reason, message) => new FuelLogError(409, "FUEL_LOG_CONFLICT", reason, message));
    }
    const updated = await this.client.fuelLog.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.fuelLogId,
      },
      data: compactRecord({
        operator_id: nullable(input.operatorId),
        work_order_id: nullable(input.workOrderId),
        fuel_type: input.fuelType,
        fueled_at: input.fueledAt,
        liters: input.liters,
        total_value: input.totalValue,
        odometer: input.odometer,
        station: nullable(input.station),
        station_type: input.stationType,
        payment_mode: input.paymentMode,
        payment_due_date: input.paymentDueDate === undefined ? undefined : new Date(`${input.paymentDueDate}T00:00:00Z`),
        fleet_card_id: nullable(input.fleetCardId),
        supplier_id: nullable(input.supplierId),
        stock_item_id: nullable(input.stockItemId),
        notes: nullable(input.notes),
        is_active: input.isActive,
        updated_by: nullable(input.updatedBy),
      }),
    });

    return updated[0] ? mapFuelLogRecord(updated[0]) : undefined;
  }

  async maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined> {
    const aggregate = await this.client.fuelLog.aggregate({
      where: {
        tenant_id: tenantId,
        vehicle_id: vehicleId,
        // Gasto retirado do relatório pelo autor: a leitura digitada errada não pode barrar a certa.
        NOT: { is_active: false, payment_mode: "expense_report" },
      },
      _max: { odometer: true },
    });

    return aggregate._max.odometer ?? undefined;
  }

  async listByVehicleAscending(tenantId: string, vehicleId: string): Promise<FuelLog[]> {
    const items = await this.client.fuelLog.findMany({
      where: {
        tenant_id: tenantId,
        vehicle_id: vehicleId,
      },
      orderBy: [{ fueled_at: "asc" }, { created_at: "asc" }, { id: "asc" }],
    });

    return items.map(mapFuelLogRecord);
  }
}

export class RlsPrismaFuelLogRepository implements FuelLogRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFuelLogInput): Promise<FuelLog> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFuelLogRepository(tx).create(input));
  }

  list(input: ListFuelLogsInput): Promise<ListFuelLogsResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFuelLogRepository(tx).list(input));
  }

  summarize(input: FuelLogFilters): Promise<FuelLogSummary> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFuelLogRepository(tx).summarize(input));
  }

  findById(tenantId: string, fuelLogId: string, visibleTo?: string): Promise<FuelLog | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFuelLogRepository(tx).findById(tenantId, fuelLogId, visibleTo));
  }

  findByIdForUpdate(tenantId: string, fuelLogId: string): Promise<FuelLog | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFuelLogRepository(tx).findByIdForUpdate(tenantId, fuelLogId));
  }

  update(input: UpdateFuelLogInput): Promise<FuelLog | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFuelLogRepository(tx).update(input));
  }

  maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaFuelLogRepository(tx).maxOdometerForVehicle(tenantId, vehicleId),
    );
  }

  listByVehicleAscending(tenantId: string, vehicleId: string): Promise<FuelLog[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaFuelLogRepository(tx).listByVehicleAscending(tenantId, vehicleId),
    );
  }
}

export async function createPrismaFuelLogRepository(): Promise<RlsPrismaFuelLogRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaFuelLogRepository(prisma);
}

function buildWhere(input: FuelLogFilters): Prisma.FuelLogWhereInput {
  const fueledAt: Prisma.DateTimeFilter = {};
  if (input.from) fueledAt.gte = input.from;
  if (input.to) fueledAt.lte = input.to;

  const search = input.search;
  const normalizedSearch = search?.toLowerCase();
  const fuelTypes = normalizedSearch
    ? FUEL_TYPES.filter((type) => FUEL_TYPE_LABELS[type].toLowerCase().includes(normalizedSearch))
    : [];

  return {
    tenant_id: input.tenantId,
    ...(input.clientActionId ? { client_action_id: input.clientActionId } : {}),
    ...(input.vehicleId ? { vehicle_id: input.vehicleId } : {}),
    station: input.station,
    payment_mode: input.paymentMode,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.from || input.to ? { fueled_at: fueledAt } : {}),
    ...(search
      ? {
          OR: [
            { station: { contains: search, mode: "insensitive" } },
            { notes: { contains: search, mode: "insensitive" } },
            { fuel_type: { contains: search, mode: "insensitive" } },
            ...(fuelTypes.length ? [{ fuel_type: { in: fuelTypes } }] : []),
            {
              vehicle: {
                is: {
                  OR: [
                    { plate: { contains: search, mode: "insensitive" } },
                    { model: { contains: search, mode: "insensitive" } },
                  ],
                },
              },
            },
            { supplier: { is: { name: { contains: search, mode: "insensitive" } } } },
          ],
        }
      : {}),
  };
}

function mapFuelLogRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly vehicle_id: string;
  readonly operator_id: string | null;
  readonly work_order_id: string | null;
  readonly fueled_at: Date;
  readonly fuel_type: string;
  readonly liters: unknown;
  readonly total_value: unknown;
  readonly odometer: number;
  readonly station: string | null;
  readonly station_type: string;
  readonly payment_mode: string;
  readonly payment_due_date: Date | null;
  readonly fleet_card_id: string | null;
  readonly supplier_id: string | null;
  readonly stock_item_id: string | null;
  readonly client_action_id: string | null;
  readonly client_action_fingerprint: string | null;
  readonly notes: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FuelLog {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    vehicleId: record.vehicle_id,
    operatorId: record.operator_id ?? undefined,
    workOrderId: record.work_order_id ?? undefined,
    fueledAt: record.fueled_at,
    fuelType: record.fuel_type as FuelType,
    liters: decimalToNumber(record.liters),
    totalValue: decimalToNumber(record.total_value),
    odometer: record.odometer,
    station: record.station ?? undefined,
    stationType: (record.station_type as StationType) ?? "external",
    paymentMode: record.payment_mode as FuelPaymentMode,
    paymentDueDate: record.payment_due_date?.toISOString().slice(0, 10),
    fleetCardId: record.fleet_card_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    stockItemId: record.stock_item_id ?? undefined,
    clientActionId: record.client_action_id ?? undefined,
    clientActionFingerprint: record.client_action_fingerprint ?? undefined,
    notes: record.notes ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function decimalToNumber(value: unknown): number {
  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : 0;
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
