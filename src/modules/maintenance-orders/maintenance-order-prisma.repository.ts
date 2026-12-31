import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { assertExpenseNotWithdrawn } from "../expense-management/withdrawn-expense-effect.js";
import type {
  CreateMaintenanceOrderInput,
  ListMaintenanceOrdersInput,
  ListMaintenanceOrdersResult,
  MaintenanceOrder,
  MaintenanceStatus,
  MaintenanceType,
  UpdateMaintenanceOrderInput,
  WorkshopStatus,
} from "./maintenance-order.types.js";
import type { MaintenanceOrderRepository } from "./maintenance-order.repository.js";
import { maintenanceDamageNotFound, MaintenanceOrderError } from "./maintenance-order.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaMaintenanceOrderRepository implements MaintenanceOrderRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateMaintenanceOrderInput): Promise<MaintenanceOrder> {
    if (input.damageId) {
      const [damage] = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM damages
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.damageId}::uuid
          AND vehicle_id = ${input.vehicleId}::uuid AND is_active
        FOR SHARE
      `;
      if (!damage) throw maintenanceDamageNotFound();
    }
    const order = await this.client.maintenanceOrder.create({
      data: {
        tenant_id: input.tenantId,
        vehicle_id: input.vehicleId,
        damage_id: input.damageId ?? null,
        expense_item_id: input.expenseItemId ?? null,
        ...(input.workshopStatus ? { workshop_status: input.workshopStatus } : {}),
        type: input.type,
        status: input.status,
        scheduled_for: input.scheduledFor ?? null,
        completed_at: input.completedAt ?? null,
        cost: input.cost ?? null,
        budget_due_date: input.budgetDueDate ?? null,
        supplier: input.supplier ?? null,
        supplier_id: input.supplierId ?? null,
        odometer: input.odometer ?? null,
        next_due_at: input.nextDueAt ?? null,
        next_due_odometer: input.nextDueOdometer ?? null,
        description: input.description,
        is_active: input.isActive ?? true,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });

    return mapMaintenanceOrderRecord(order);
  }

  async list(input: ListMaintenanceOrdersInput): Promise<ListMaintenanceOrdersResult> {
    const where = await this.visibleWhere(input.tenantId, input.visibleTo, buildWhere(input));
    const [items, total] = await Promise.all([
      this.client.maintenanceOrder.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.maintenanceOrder.count({ where }),
    ]);

    return {
      items: items.map(mapMaintenanceOrderRecord),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, maintenanceOrderId: string, visibleTo?: string): Promise<MaintenanceOrder | undefined> {
    const order = await this.client.maintenanceOrder.findFirst({
      where: await this.visibleWhere(tenantId, visibleTo, { tenant_id: tenantId, id: maintenanceOrderId }),
    });

    return order ? mapMaintenanceOrderRecord(order) : undefined;
  }

  /**
   * B-VIATURA-PATIO-BASE — cada pátio vê as manutenções das suas viaturas, como nos abastecimentos: as do alcance e as ainda sem
   * base. O que a própria pessoa abriu continua à vista dela. `AND`: a busca já traz o seu próprio `OR`.
   */
  private async visibleWhere(
    tenantId: string,
    visibleTo: string | undefined,
    where: Prisma.MaintenanceOrderWhereInput,
  ): Promise<Prisma.MaintenanceOrderWhereInput> {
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

  async update(input: UpdateMaintenanceOrderInput): Promise<MaintenanceOrder | undefined> {
    if (input.isActive === false || input.supplierId !== undefined) {
      const locked = await this.client.$queryRaw<Array<{ workshop_status: string }>>`
        SELECT workshop_status FROM maintenance_orders WHERE tenant_id = ${input.tenantId}::uuid
          AND id = ${input.maintenanceOrderId}::uuid FOR UPDATE`;
      if (locked[0] && (locked[0].workshop_status === "confirmed" || locked[0].workshop_status === "in_service")) {
        throw new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", "workshop_active", "Finish the workshop appointment first.");
      }
    }
    if (input.isActive === true) {
      await assertExpenseNotWithdrawn(this.client, { tenantId: input.tenantId, kind: "maintenance_order", id: input.maintenanceOrderId },
        (reason, message) => new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", reason, message));
    }
    const updated = await this.client.maintenanceOrder.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.maintenanceOrderId,
      },
      data: compactRecord({
        type: input.type,
        status: input.status,
        scheduled_for: nullable(input.scheduledFor),
        completed_at: nullable(input.completedAt),
        cost: nullable(input.cost),
        supplier: nullable(input.supplier),
        supplier_id: input.supplierId,
        odometer: nullable(input.odometer),
        next_due_at: nullable(input.nextDueAt),
        next_due_odometer: nullable(input.nextDueOdometer),
        description: input.description,
        is_active: input.isActive,
        updated_by: nullable(input.updatedBy),
      }),
    });

    return updated[0] ? mapMaintenanceOrderRecord(updated[0]) : undefined;
  }

  async transitionWorkshop(tenantId: string, id: string, expected: WorkshopStatus, next: WorkshopStatus, userId: string, expectedSupplierId?: string): Promise<MaintenanceOrder | undefined> {
    if (next === "confirmed") {
      const parent = await this.client.$queryRaw<Array<{ vehicle_id: string }>>`
        SELECT vehicle_id::text FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND is_active`;
      if (!parent[0]) return undefined;
      const vehicleId = parent[0].vehicle_id;
      await this.client.$queryRaw`SELECT id FROM vehicles WHERE tenant_id = ${tenantId}::uuid AND id = ${vehicleId}::uuid FOR UPDATE`;
      const active = await this.client.$queryRaw<Array<{ active: boolean }>>`
        SELECT EXISTS (SELECT 1 FROM field_dispatches WHERE tenant_id = ${tenantId}::uuid AND tow_vehicle_id = ${vehicleId}::uuid
          AND status IN ('assigned', 'accepted', 'on_route', 'arrived', 'in_service', 'reassigned')) AS active`;
      if (active[0]?.active) throw new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", "vehicle_dispatched", "Vehicle is assigned to an active dispatch.");
    }
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      UPDATE maintenance_orders SET workshop_status = ${next},
        vehicle_stopped_at = CASE WHEN ${next} = 'confirmed' THEN now() ELSE vehicle_stopped_at END,
        vehicle_restored_at = CASE WHEN ${next} IN ('done', 'canceled') AND vehicle_stopped_at IS NOT NULL THEN now() ELSE vehicle_restored_at END,
        updated_by = ${userId}::uuid, updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND is_active AND workshop_status = ${expected}
        AND supplier_id IS NOT DISTINCT FROM ${expectedSupplierId ?? null}::uuid
        AND (${next} <> 'confirmed' OR (supplier_id IS NOT NULL AND scheduled_for IS NOT NULL
          AND status NOT IN ('concluida', 'cancelada')))
      RETURNING id`;
    return rows[0] ? this.findById(tenantId, id) : undefined;
  }

  async maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined> {
    const aggregate = await this.client.maintenanceOrder.aggregate({
      where: {
        tenant_id: tenantId,
        vehicle_id: vehicleId,
        // Gasto retirado do relatório pelo autor: a leitura digitada errada não pode barrar a certa.
        NOT: { is_active: false, expense_item_id: { not: null } },
      },
      _max: { odometer: true },
    });

    return aggregate._max.odometer ?? undefined;
  }

  async hasActiveMaintenance(tenantId: string, vehicleId: string): Promise<boolean> {
    const rows = await this.client.$queryRaw<Array<{ active: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND vehicle_id = ${vehicleId}::uuid
        AND is_active AND (status = 'em_execucao' OR workshop_status IN ('confirmed', 'in_service'))) AS active`;
    return rows[0]?.active ?? false;
  }

  async listDuePreventive(tenantId: string, now: Date, until: Date, visibleTo?: string): Promise<MaintenanceOrder[]> {
    const items = await this.client.maintenanceOrder.findMany({
      where: await this.visibleWhere(tenantId, visibleTo, {
        tenant_id: tenantId,
        type: "preventiva",
        status: "agendada",
        is_active: true,
        OR: [
          { scheduled_for: { gte: now, lte: until } },
          { next_due_odometer: { not: null } },
        ],
      }),
      orderBy: [{ scheduled_for: "asc" }, { created_at: "asc" }],
    });

    return items.map(mapMaintenanceOrderRecord);
  }
}

export class RlsPrismaMaintenanceOrderRepository implements MaintenanceOrderRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateMaintenanceOrderInput): Promise<MaintenanceOrder> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).create(input),
    );
  }

  list(input: ListMaintenanceOrdersInput): Promise<ListMaintenanceOrdersResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).list(input),
    );
  }

  findById(tenantId: string, maintenanceOrderId: string, visibleTo?: string): Promise<MaintenanceOrder | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).findById(tenantId, maintenanceOrderId, visibleTo),
    );
  }

  update(input: UpdateMaintenanceOrderInput): Promise<MaintenanceOrder | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).update(input),
    );
  }

  transitionWorkshop(tenantId: string, id: string, expected: WorkshopStatus, next: WorkshopStatus, userId: string, expectedSupplierId?: string): Promise<MaintenanceOrder | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaMaintenanceOrderRepository(tx).transitionWorkshop(tenantId, id, expected, next, userId, expectedSupplierId));
  }

  maxOdometerForVehicle(tenantId: string, vehicleId: string): Promise<number | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).maxOdometerForVehicle(tenantId, vehicleId),
    );
  }

  hasActiveMaintenance(tenantId: string, vehicleId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).hasActiveMaintenance(tenantId, vehicleId),
    );
  }

  listDuePreventive(tenantId: string, now: Date, until: Date, visibleTo?: string): Promise<MaintenanceOrder[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaMaintenanceOrderRepository(tx).listDuePreventive(tenantId, now, until, visibleTo),
    );
  }
}

export async function createPrismaMaintenanceOrderRepository(): Promise<RlsPrismaMaintenanceOrderRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaMaintenanceOrderRepository(prisma);
}

function buildWhere(input: ListMaintenanceOrdersInput): Prisma.MaintenanceOrderWhereInput {
  const scheduledFor: Prisma.DateTimeNullableFilter = {};
  if (input.scheduledFrom) scheduledFor.gte = input.scheduledFrom;
  if (input.scheduledTo) scheduledFor.lte = input.scheduledTo;

  return {
    tenant_id: input.tenantId,
    ...(input.vehicleId ? { vehicle_id: input.vehicleId } : {}),
    ...(input.type ? { type: input.type } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.scheduledFrom || input.scheduledTo ? { scheduled_for: scheduledFor } : {}),
    ...(input.search
      ? {
          OR: [
            { description: { contains: input.search, mode: "insensitive" } },
            { supplier: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapMaintenanceOrderRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly vehicle_id: string;
  readonly damage_id: string | null;
  readonly expense_item_id: string | null;
  readonly type: string;
  readonly status: string;
  readonly scheduled_for: Date | null;
  readonly completed_at: Date | null;
  readonly cost: unknown;
  readonly budget_due_date: Date | null;
  readonly supplier: string | null;
  readonly supplier_id: string | null;
  readonly odometer: number | null;
  readonly next_due_at: Date | null;
  readonly next_due_odometer: number | null;
  readonly workshop_status?: string;
  readonly vehicle_stopped_at?: Date | null;
  readonly vehicle_restored_at?: Date | null;
  readonly description: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): MaintenanceOrder {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    vehicleId: record.vehicle_id,
    damageId: record.damage_id ?? undefined,
    expenseItemId: record.expense_item_id ?? undefined,
    workshopStatus: (record.workshop_status ?? "scheduled") as WorkshopStatus,
    vehicleStoppedAt: record.vehicle_stopped_at ?? undefined,
    vehicleRestoredAt: record.vehicle_restored_at ?? undefined,
    type: record.type as MaintenanceType,
    status: record.status as MaintenanceStatus,
    scheduledFor: record.scheduled_for ?? undefined,
    completedAt: record.completed_at ?? undefined,
    cost: record.cost === null || record.cost === undefined ? undefined : decimalToNumber(record.cost),
    budgetDueDate: record.budget_due_date ?? undefined,
    supplier: record.supplier ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    odometer: record.odometer ?? undefined,
    nextDueAt: record.next_due_at ?? undefined,
    nextDueOdometer: record.next_due_odometer ?? undefined,
    description: record.description,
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
