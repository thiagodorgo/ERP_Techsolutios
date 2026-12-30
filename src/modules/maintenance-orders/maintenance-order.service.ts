import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import { deriveCompetencia } from "../../config/business-time.js";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { assertFleetSourceTitleAccess, newFleetYardAccess, reconcileFleetCostInUnit } from "../fleet-finance/fleet-cost-link.js";
import {
  confirmReviewedPayable, fleetPayableSnapshot, isFleetPayableReviewPending, parseFleetPayableSelection, requireFleetPayableReview,
} from "../fleet-finance/fleet-payable-review.js";
import type { FleetCost } from "../fleet-finance/fleet-cost.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import type { MaintenanceCostUnit } from "./maintenance-cost-unit.js";
import { env } from "../../config/env.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import { creationRequirementMissing } from "../creation-requirements/creation-requirements.js";
import { createDefaultFuelLogService } from "../fuel-logs/fuel-log.service.js";
import { createDefaultScheduledNotificationService } from "../notifications/scheduled-notification.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import {
  InMemoryMaintenanceOrderItemRepository,
  type MaintenanceOrderItemRepository,
} from "./maintenance-order-item.repository.js";
import type {
  MaintenanceItemType,
  MaintenanceOrderItem,
  MaintenanceOrderTotals,
} from "./maintenance-order-item.types.js";
import {
  computeLineTotal,
  parseItemDescription,
  parseItemType,
  parseOptionalItemDescription,
  parseOptionalItemNotes,
  parseOptionalItemType,
  parseOptionalQuantity,
  parseOptionalUnitValue,
  parseQuantity,
  parseUnitValue,
  roundMoney,
} from "./maintenance-order-item.validators.js";
import {
  InMemoryMaintenanceOrderRepository,
  type MaintenanceOrderRepository,
} from "./maintenance-order.repository.js";
import type {
  FleetOdometerSuggestion,
  TraccarOdometerSample,
} from "./maintenance-order.fleet-odometer.js";
import { traccarSampleKm } from "./maintenance-order.fleet-odometer.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import type {
  CreateMaintenanceOrderInput,
  ListMaintenanceOrdersInput,
  ListMaintenanceOrdersResult,
  MaintenanceOrder,
  MaintenanceOrderActorContext,
  MaintenanceStatus,
  UpdateMaintenanceOrderInput,
  WorkshopStatus,
} from "./maintenance-order.types.js";
import { DEFAULT_MAINTENANCE_STATUS, MaintenanceOrderError } from "./maintenance-order.types.js";
import {
  assertMaintenanceStatusTransition,
  parseCost,
  parseLimit,
  parseMaintenanceType,
  parseOffset,
  parseOptionalCost,
  parseBudgetDueDate,
  parseOptionalDate,
  parseOptionalMaintenanceStatus,
  parseOptionalMaintenanceType,
  parseOptionalOdometer,
  parseOptionalDescription,
  parseOptionalSearch,
  parseOptionalSupplier,
  parseOptionalUuid,
  parseMaintenanceStatus,
  parseRequiredDescription,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./maintenance-order.validators.js";

type RawRecord = Record<string, unknown>;

/**
 * Effect payload for the "next maintenance due" notification (D-Ω4C-MANUT-NEXTDUE-NOTIF). The service builds the
 * DETERMINISTIC client_action_id here so the dedupe lives in this module; the resolver only forwards it to the
 * notifications engine (source_type=maintenance_item). Reprocessing the SAME order reuses the same key → the
 * engine returns the existing definition (no duplication).
 *
 * SECURITY (R-Ω4C-PR06): this reminder is INTRINSICALLY PRIVATE (creator/responsible only). The payload carries
 * NO visibility choice — the domain effect fixes `visibility: 'private'` at the engine boundary, so a holder of
 * `maintenance_orders:create` WITHOUT `notifications:create` can never trigger a tenant-wide broadcast. Deliberate
 * public/custom broadcast stays gated behind POST /notifications/scheduled (`notifications:create`).
 */
export type MaintenanceNextDueNotificationInput = {
  readonly maintenanceOrderId: string;
  readonly notifyAt: Date;
  readonly clientActionId: string;
  readonly title: string;
  readonly message: string;
};

/**
 * Tenant-scoped reads/effects used to enforce cross-entity rules. Each resolver receives the acting tenant
 * context so a cross-tenant / missing id resolves to "not found".
 * - `resolveVehicle` validates the required `vehicle_id`.
 * - `maxFuelLogOdometer` reuses the F1 read (odometer suggestion + monotonic guard).
 * - `scheduleNextDueNotification` is the DOMAIN EFFECT that creates the ScheduledNotification via the engine
 *   (service→service; NÃO exige `notifications:create` do usuário).
 */
/**
 * Ω4C PR-08b — o contrato NÃO-AMPLIFICADOR da baixa do item Tipo=ESTOQUE: o item informa QUAL item de estoque e a
 * quantidade TRAVADA (a quantity da linha). O seam do inventory FIXA tipo/custódia/reason/source. `sourceId` = o id
 * PRÉ-GERADO do maintenance_order_item (EXIT-first).
 */
export type MaintenanceStockExitInput = {
  readonly sourceId: string;
  readonly stockItemId: string;
  readonly quantity: number;
  readonly vehicleId?: string;
};

/** B-FROTA-COMPRAS fatia (a) — fornecedor resolvido no tenant (e no alcance) do ator; `null` = não encontrado. */
export type MaintenanceResolvedSupplier = { readonly id: string; readonly name: string };

export type MaintenanceOrderReferenceResolvers = {
  readonly itemUnit?: MaintenanceItemUnitOfWork;
  readonly costUnit?: MaintenanceCostUnit;
  readonly resolveVehicle?: (actor: MaintenanceOrderActorContext, id: string) => Promise<boolean>;
  readonly resolveWorkshopVehicle?: (actor: MaintenanceOrderActorContext, id: string) => Promise<boolean>;
  readonly resolveWorkshopSupplier?: (actor: MaintenanceOrderActorContext, id: string) => Promise<boolean>;
  /**
   * B-FROTA-COMPRAS fatia (a) — resolve o fornecedor TIPADO no tenant do ator, com a mesma visibilidade da rota
   * /suppliers. Outro tenant, fora do alcance ou inexistente → `null` (404 uniforme no serviço).
   */
  readonly resolveSupplier?: (actor: MaintenanceOrderActorContext, id: string) => Promise<MaintenanceResolvedSupplier | null>;
  readonly maxFuelLogOdometer?: (
    actor: MaintenanceOrderActorContext,
    vehicleId: string,
  ) => Promise<number | undefined>;
  readonly scheduleNextDueNotification?: (
    actor: MaintenanceOrderActorContext,
    input: MaintenanceNextDueNotificationInput,
  ) => Promise<void>;
  /**
   * Ω4C PR-08b — EFEITO DE DOMÍNIO service→service: posta a baixa de estoque do item Tipo=ESTOQUE no
   * InventoryService (sem `stock_movements:create` do usuário). O erro do seam (409 insufficient_balance) PROPAGA.
   */
  readonly postStockExit?: (actor: MaintenanceOrderActorContext, input: MaintenanceStockExitInput) => Promise<void>;
  /** Ω4C PR-08b — estorno compensatório da baixa (soft-delete do item). No-op idempotente. */
  readonly reverseStockExit?: (actor: MaintenanceOrderActorContext, itemId: string) => Promise<void>;
  /** Ω4C PR-08b — existe baixa ATIVA (não estornada) deste item? (trava de edição RN-BAIXA-07 + badge). */
  readonly hasActiveStockExit?: (actor: MaintenanceOrderActorContext, itemId: string) => Promise<boolean>;
  /** B-FROTA-TRACCAR-KM — módulos provisionados da organização (formas canônicas; escopo CA-03). */
  readonly enabledModulesForTenant?: (actor: MaintenanceOrderActorContext) => Promise<readonly string[]>;
  /** B-FROTA-TRACCAR-KM — amostras de telemetria POR VIATURA (maior odômetro Traccar). */
  readonly listTraccarOdometerSamples?: (
    actor: MaintenanceOrderActorContext,
    vehicleId: string,
  ) => Promise<readonly TraccarOdometerSample[]>;
};

// A unidade lê a situação da ordem sob a mesma trava usada na conclusão.
export interface MaintenanceItemUnitOfWork {
  run<T>(
    actor: MaintenanceOrderActorContext,
    orderId: string,
    work: (
      items: MaintenanceOrderItemRepository,
      postExit: (input: MaintenanceStockExitInput) => Promise<void>,
      reverseExit: (id: string) => Promise<void>,
      lockStockItem: (id: string) => Promise<void>,
      lockedOrderStatus: MaintenanceStatus | undefined,
      hasActiveStockExit: (id: string) => Promise<boolean>,
    ) => Promise<T>,
  ): Promise<T>;
}

export type MaintenanceOrderDetailResult = {
  readonly order: MaintenanceOrder;
  readonly items: readonly MaintenanceOrderItem[];
  readonly totals: MaintenanceOrderTotals;
};

export type MaintenanceOdometerSuggestion = FleetOdometerSuggestion | null;

const EMPTY_TOTALS: MaintenanceOrderTotals = { totalServices: 0, totalProducts: 0, total: 0, itemCount: 0 };

export class MaintenanceOrderService {
  constructor(
    private readonly repository: MaintenanceOrderRepository,
    private readonly references: MaintenanceOrderReferenceResolvers = {},
    private readonly itemRepository: MaintenanceOrderItemRepository = new InMemoryMaintenanceOrderItemRepository(),
  ) {}

  async list(actor: MaintenanceOrderActorContext, query: RawRecord): Promise<ListMaintenanceOrdersResult> {
    const input: ListMaintenanceOrdersInput = {
      tenantId: actor.tenantId,
      visibleTo: actor.userId,
      vehicleId: parseOptionalUuid(query.vehicle_id ?? query.vehicleId, "vehicleId"),
      type: parseOptionalMaintenanceType(query.type),
      status: parseOptionalMaintenanceStatus(query.status),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      scheduledFrom: parseOptionalDate(query.scheduled_from ?? query.scheduledFrom, "scheduledFrom"),
      scheduledTo: parseOptionalDate(query.scheduled_to ?? query.scheduledTo, "scheduledTo"),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.list(input);
  }

  // Totais (Σ itens) DERIVADOS por ordem, para a lista de cabeçalhos. Batch dos itens ATIVOS das ordens da página.
  async totalsForOrders(
    actor: MaintenanceOrderActorContext,
    orderIds: readonly string[],
  ): Promise<Map<string, MaintenanceOrderTotals>> {
    const result = new Map<string, MaintenanceOrderTotals>();
    if (orderIds.length === 0) return result;

    const items = await this.itemRepository.listByOrderIds(actor.tenantId, orderIds);
    const grouped = new Map<string, MaintenanceOrderItem[]>();
    for (const item of items) {
      const bucket = grouped.get(item.maintenanceOrderId);
      if (bucket) bucket.push(item);
      else grouped.set(item.maintenanceOrderId, [item]);
    }
    for (const [orderId, orderItems] of grouped) {
      result.set(orderId, computeTotals(orderItems));
    }
    return result;
  }

  async listPayableReview(actor: MaintenanceOrderActorContext, query: RawRecord) {
    return this.runPayableReview(actor, [], async (orders, orderItems, finance) => {
      const page = await orders.list({
        tenantId: actor.tenantId, status: "concluida", isActive: true,
        limit: parseLimit(query.limit), offset: parseOffset(query.offset),
      });
      const lines = await orderItems.listByOrderIds(actor.tenantId, page.items.map(({ id }) => id));
      const items = [];
      for (const order of page.items) {
        const cost = maintenancePayableCost(order, lines.filter(({ maintenanceOrderId }) => maintenanceOrderId === order.id), true);
        if (isReviewableMaintenanceCost(cost) && await isFleetPayableReviewPending(finance, actor.tenantId, cost.sourceType, order.id)) {
          items.push(fleetPayableSnapshot(cost));
        }
      }
      const nextOffset = page.offset + page.items.length;
      return { items, nextOffset: nextOffset < page.total ? nextOffset : null };
    });
  }

  async confirmPayableReview(actor: MaintenanceOrderActorContext, body: RawRecord) {
    const items = parseFleetPayableSelection(body.items, "maintenance_order");
    return this.runPayableReview(actor, items.map(({ id }) => id), async (orders, orderItems, finance) => {
      const results = [];
      for (const reviewed of items) {
        const order = await this.getEntity(actor, reviewed.id, orders);
        const lines = await orderItems.listByOrder(actor.tenantId, order.id);
        const cost = maintenancePayableCost(order, lines, true);
        results.push(await confirmReviewedPayable(finance, actor, isReviewableMaintenanceCost(cost) ? cost : undefined, reviewed));
      }
      return results;
    });
  }

  async assertManualPayableAlreadyLinked(actor: MaintenanceOrderActorContext, orderId: string): Promise<void> {
    const unit = this.references.costUnit;
    if (!unit) {
      this.assertNotPaidByExpenseReport(await this.getEntity(actor, orderId));
      return;
    }
    await unit.run(actor, [orderId], async (orders, _items, finance) => {
      const order = await this.getEntity(actor, orderId, orders);
      this.assertNotPaidByExpenseReport(order);
      if (finance && order.status === "concluida" && await isFleetPayableReviewPending(finance, actor.tenantId, "maintenance_order", orderId)) {
        throw new MaintenanceOrderError(409, "MAINTENANCE_ORDER_CONFLICT", "maintenance_review_required", "Confira e selecione a manutenção no inventário antes de lançar a primeira conta.");
      }
    });
  }

  private assertNotPaidByExpenseReport(order: MaintenanceOrder): void {
    if (order.expenseItemId) {
      throw new MaintenanceOrderError(409, "MAINTENANCE_ORDER_CONFLICT", "expense_report_already_paid", "Este gasto já está no relatório de despesas.");
    }
  }

  private runPayableReview<T>(
    actor: MaintenanceOrderActorContext,
    ids: readonly string[],
    work: (orders: MaintenanceOrderRepository, items: MaintenanceOrderItemRepository, finance: FinancialUowContext) => Promise<T>,
  ): Promise<T> {
    const unit = this.references.costUnit;
    if (!unit) throw new MaintenanceOrderError(403, "MAINTENANCE_ORDER_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    const run = () => unit.run(actor, ids, (orders, items, finance, scope) =>
      work(orders, items, requireFleetPayableReview(finance, scope)));
    if (this.references.itemUnit) return run();

    // Na memória, a trava da ordem precede o mutex financeiro, como em update().
    return [...ids].sort().reduceRight(
      (next, id) => () => withMemoryMaintenanceOrderLock(actor.tenantId, id, next), run,
    )();
  }

  /** Registra um serviço já realizado. O chamador fornece o repositório da transação do RDV. */
  async createFromExpenseReport(actor: MaintenanceOrderActorContext, expense: {
    readonly itemId: string;
    readonly vehicleId: string;
    readonly description: string;
    readonly spentAt: Date;
    readonly amount: number;
    readonly odometer?: number;
    readonly supplier?: string;
  }): Promise<MaintenanceOrder> {
    const cost = parseCost(expense.amount);
    if (new Prisma.Decimal(cost).decimalPlaces() > 2) {
      throw new MaintenanceOrderError(400, "MAINTENANCE_INVALID", "fractional_cent", "O custo da manutenção deve ter centavos inteiros.");
    }
    if (cost >= 100_000_000_000_000) {
      throw new MaintenanceOrderError(400, "MAINTENANCE_INVALID", "invalid_cost", "O custo da manutenção excede o limite de precisão.");
    }
    await this.assertVehicleReference(actor, expense.vehicleId);
    if (expense.odometer !== undefined) {
      await this.assertOdometerMonotonic(actor, expense.vehicleId, expense.odometer);
    }
    return this.repository.create({
      tenantId: actor.tenantId,
      vehicleId: expense.vehicleId,
      expenseItemId: expense.itemId,
      type: "corretiva",
      status: "concluida",
      workshopStatus: "done",
      completedAt: expense.spentAt,
      cost,
      supplier: expense.supplier ?? "Oficina não informada",
      odometer: expense.odometer,
      description: expense.description,
      isActive: true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async create(actor: MaintenanceOrderActorContext, body: RawRecord): Promise<MaintenanceOrder> {
    const vehicleId = parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    const damageId = parseOptionalUuid(body.damage_id ?? body.damageId, "damageId");
    if (damageId && (!actor.permissions.includes("damages:read") || !actor.permissions.includes("screen:fleet.damages"))) {
      throw new MaintenanceOrderError(403, "MAINTENANCE_FORBIDDEN", "permission_required", "É necessário acesso aos danos da Frota.");
    }
    await this.assertVehicleReference(actor, vehicleId);

    const odometer = parseOptionalOdometer(body.odometer);
    if (odometer !== undefined) {
      await this.assertOdometerMonotonic(actor, vehicleId, odometer);
    }

    const nextDueAt = parseOptionalDate(body.next_due_at ?? body.nextDueAt, "nextDueAt");
    const nextDueOdometer = parseOptionalOdometer(body.next_due_odometer ?? body.nextDueOdometer, "next_due_odometer");
    const supplierLink = await this.resolveSupplierLink(actor, body);
    const supplierLabel = parseOptionalSupplier(body.supplier);

    // A porta pública agenda a ordem. Toda alteração posterior de estado passa pela R2.1.
    const input: CreateMaintenanceOrderInput = {
      tenantId: actor.tenantId,
      vehicleId,
      damageId,
      type: parseMaintenanceType(body.type),
      status: DEFAULT_MAINTENANCE_STATUS,
      scheduledFor: parseOptionalDate(body.scheduled_for ?? body.scheduledFor, "scheduledFor"),
      completedAt: parseOptionalDate(body.completed_at ?? body.completedAt, "completedAt"),
      cost: parseOptionalCost(body.cost),
      budgetDueDate: parseBudgetDueDate(body.budget_due_date ?? body.budgetDueDate),
      supplier: supplierLabel ?? supplierLink?.name ?? undefined,
      supplierId: supplierLink?.id ?? undefined,
      odometer,
      nextDueAt,
      nextDueOdometer,
      description: parseRequiredDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (!input.supplier && !input.supplierId) {
      throw {
        ...creationRequirementMissing("maintenanceOrder", "workshop"),
        message: "Informe a oficina ou o prestador da manutenção.",
      };
    }
    if (input.cost === undefined && input.budgetDueDate === undefined) {
      throw new MaintenanceOrderError(422, "MAINTENANCE_INVALID", "maintenance_budget_required", "Informe o custo ou o prazo para orçamento.");
    }
    if (input.cost !== undefined && input.budgetDueDate !== undefined) {
      throw new MaintenanceOrderError(422, "MAINTENANCE_INVALID", "maintenance_budget_conflict", "Informe o custo ou o prazo para orçamento, apenas um deles.");
    }
    const created = await this.repository.create(input);

    if (nextDueAt !== undefined) {
      await this.emitNextDueNotification(actor, created);
    }

    return created;
  }

  async get(actor: MaintenanceOrderActorContext, maintenanceOrderId: string): Promise<MaintenanceOrder> {
    return this.getEntity(actor, maintenanceOrderId);
  }

  async workshop(actor: MaintenanceOrderActorContext, maintenanceOrderId: string, body: RawRecord): Promise<MaintenanceOrder> {
    if (!actor.permissions.includes("maintenance_orders:update") || !actor.permissions.includes("maintenance_orders:workshop")) {
      throw new MaintenanceOrderError(403, "MAINTENANCE_FORBIDDEN", "permission_required", "Workshop permission is required.");
    }
    const current = await this.getEntity(actor, maintenanceOrderId);
    if (!this.references.resolveWorkshopVehicle || !(await this.references.resolveWorkshopVehicle(actor, current.vehicleId))) {
      throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
    }
    const next = body.status;
    const transitions: Record<WorkshopStatus, readonly WorkshopStatus[]> = {
      scheduled: ["confirmed", "canceled"], confirmed: ["in_service", "canceled"],
      in_service: ["done", "canceled"], done: [], canceled: [],
    };
    const previous = current.workshopStatus ?? "scheduled";
    if (typeof next !== "string" || !Object.hasOwn(transitions, next)) {
      throw new MaintenanceOrderError(400, "MAINTENANCE_INVALID", "invalid_workshop_status", "Invalid workshop status.");
    }
    const desired = next as WorkshopStatus;
    if (!current.isActive || (desired === "confirmed" && (current.status === "concluida" || current.status === "cancelada")) || !transitions[previous].includes(desired)) {
      throw new MaintenanceOrderError(422, "MAINTENANCE_INVALID", "invalid_workshop_transition", "Invalid workshop transition.");
    }
    if (desired === "confirmed") {
      if (current.createdBy === actor.userId) {
        throw new MaintenanceOrderError(403, "MAINTENANCE_FORBIDDEN", "self_workshop_confirmation", "The creator cannot confirm their own workshop appointment.");
      }
      if (!current.supplierId || !current.scheduledFor) {
        throw new MaintenanceOrderError(422, "MAINTENANCE_INVALID", "workshop_details_required", "Workshop and appointment time are required.");
      }
      if (!this.references.resolveWorkshopSupplier || !(await this.references.resolveWorkshopSupplier(actor, current.supplierId))) {
        throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
      }
    }
    if (desired !== "confirmed" && current.supplierId &&
      !(await this.references.resolveSupplier?.(actor, current.supplierId))) {
      throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
    }
    try {
      const updated = await this.repository.transitionWorkshop(
        actor.tenantId, current.id, previous, desired, actor.userId, current.supplierId,
      );
      if (!updated) throw new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", "workshop_changed", "Workshop appointment changed; retry.");
      return updated;
    } catch (error) {
      if ((error instanceof Error && error.message === "workshop_vehicle_conflict") ||
        databaseErrorCodes(error).some((code) => code === "23505" || code === "P2002")) {
        throw new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", "workshop_vehicle_conflict", "Vehicle already has a confirmed workshop appointment.");
      }
      throw error;
    }
  }

  // GET detalhe — cabeçalho + itens + totais DERIVADOS.
  async getWithDetail(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
  ): Promise<MaintenanceOrderDetailResult> {
    const order = await this.getEntity(actor, maintenanceOrderId);
    const items = await this.itemRepository.listByOrder(actor.tenantId, order.id);
    return { order, items, totals: computeTotals(items) };
  }

  async update(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    body: RawRecord,
  ): Promise<MaintenanceOrder> {
    const current = await this.getEntity(actor, maintenanceOrderId);
    const changesWorkshop = body.is_active === false || body.isActive === false ||
      body.supplier_id !== undefined || body.supplierId !== undefined;
    const assertWorkshopEditable = (order: MaintenanceOrder): void => {
      if (changesWorkshop && (order.workshopStatus === "confirmed" || order.workshopStatus === "in_service")) {
        throw new MaintenanceOrderError(409, "MAINTENANCE_CONFLICT", "workshop_active", "Finish the workshop appointment first.");
      }
    };
    assertWorkshopEditable(current);

    const odometer = parseOptionalOdometer(body.odometer);
    if (odometer !== undefined) {
      await this.assertOdometerMonotonic(actor, current.vehicleId, odometer);
    }

    const nextStatus =
      body.status === undefined || body.status === null || body.status === ""
        ? undefined
        : parseMaintenanceStatus(body.status);
    const scheduledFor = parseOptionalDate(body.scheduled_for ?? body.scheduledFor, "scheduledFor");
    const completedAt = parseOptionalDate(body.completed_at ?? body.completedAt, "completedAt");
    const cost = parseOptionalCost(body.cost);

    const nextDueProvided = body.next_due_at !== undefined || body.nextDueAt !== undefined;
    const nextDueAt = parseOptionalDate(body.next_due_at ?? body.nextDueAt, "nextDueAt");
    const nextDueOdometerProvided = body.next_due_odometer !== undefined || body.nextDueOdometer !== undefined;
    const nextDueOdometer = parseOptionalOdometer(body.next_due_odometer ?? body.nextDueOdometer, "next_due_odometer");
    const supplierLabel = parseOptionalSupplier(body.supplier);
    const supplierKey = Object.hasOwn(body, "supplierId") ? "supplierId" : Object.hasOwn(body, "supplier_id") ? "supplier_id" : undefined;
    const requestedSupplier = supplierKey && body[supplierKey];
    const requestedSupplierId = typeof requestedSupplier === "string" ? requestedSupplier.trim() || undefined : requestedSupplier ?? undefined;
    const changesSupplierLink = (order: MaintenanceOrder) => supplierKey !== undefined && requestedSupplierId !== order.supplierId;
    const supplierLink = current.status === "concluida" && changesSupplierLink(current)
      ? undefined
      : await this.resolveSupplierLink(actor, body);
    const supplier = supplierLabel ?? supplierLink?.name;
    const orderId = current.id;

    const input: UpdateMaintenanceOrderInput = {
      tenantId: actor.tenantId,
      maintenanceOrderId: orderId,
      type: parseOptionalMaintenanceType(body.type),
      status: nextStatus,
      scheduledFor,
      completedAt,
      cost,
      supplier,
      supplierId: supplierLink === undefined ? undefined : supplierLink?.id ?? null,
      odometer,
      nextDueAt: nextDueProvided ? nextDueAt : undefined,
      nextDueOdometer: nextDueOdometerProvided ? nextDueOdometer : undefined,
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const save = async (
      orders: MaintenanceOrderRepository,
      items: MaintenanceOrderItemRepository,
      finance?: FinancialUowContext,
      scope?: EffectiveUserAccessScope,
    ) => {
      const locked = await orders.findById(actor.tenantId, input.maintenanceOrderId);
      if (!locked) return undefined;

      if (changesSupplierLink(locked) || (cost !== undefined && cost !== locked.cost) ||
          (input.supplier !== undefined && input.supplier !== locked.supplier) ||
          (input.supplierId !== undefined && input.supplierId !== (locked.supplierId ?? null))) {
        this.assertOrderItemsOpen(locked.status);
      }
      assertWorkshopEditable(locked);
      if (nextStatus !== undefined && nextStatus !== locked.status) {
        assertMaintenanceStatusTransition(locked.status, nextStatus);
        if (nextStatus === "concluida") {
          this.assertCompletionRequirements(cost ?? locked.cost, completedAt ?? locked.completedAt);
        }
      }

      const saved = await orders.update(input);
      if (saved && finance && (locked.status === "concluida" || saved.status === "concluida") &&
          (nextStatus !== undefined || input.isActive !== undefined || cost !== undefined ||
           completedAt !== undefined || input.supplier !== undefined || input.supplierId !== undefined)) {
        const lines = await items.listByOrder(actor.tenantId, saved.id);
        const actualCost = maintenancePayableCost(saved, lines, locked.status === "concluida");
        const existing = await finance.titles.findActiveBySource(actor.tenantId, "maintenance_order", saved.id, "payable");
        const closesOrder = locked.status !== "concluida" && saved.status === "concluida";
        const postingCost = existing && locked.completedAt?.getTime() === saved.completedAt?.getTime()
          ? { ...actualCost, incurredAt: existing.issueDate, dueDate: existing.dueDate }
          : { ...actualCost, postLateAt: closesOrder ? new Date() : undefined };
        const outcome = await reconcileFleetCostInUnit(finance, actor, {
          ...postingCost, recreateAfterReactivation: !locked.isActive && saved.isActive,
        }, (title) => assertFleetSourceTitleAccess(title, scope, actor.userId, locked.createdBy),
        newFleetYardAccess(scope, () => new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.")));
        const incurredPeriod = deriveCompetencia(actualCost.incurredAt);
        // Reenvio sem mudança não devolve o título: o mês lançado é o da conta que já existe.
        const posted = outcome.kind === "unchanged" ? existing : "title" in outcome && outcome.kind !== "removed" ? outcome.title : undefined;
        if (posted && posted.competencia !== incurredPeriod) {
          return { ...saved, accountingPosting: { incurredPeriod, postedPeriod: posted.competencia } };
        }
      }
      return saved;
    };
    const saveOrder = () => this.references.costUnit
      ? this.references.costUnit.run(actor, [orderId], save)
      : save(this.repository, this.itemRepository);
    const updated = await (this.references.itemUnit
      ? saveOrder()
      : withMemoryMaintenanceOrderLock(actor.tenantId, orderId, saveOrder));

    if (!updated) {
      throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
    }

    // Efeito de domínio: só quando o corpo informa next_due_at (evita re-disparo em PATCH não relacionado). O
    // dedupe por client_action_id determinístico garante que reprocessar a MESMA ordem não duplica.
    if (nextDueProvided && updated.nextDueAt !== undefined) {
      await this.emitNextDueNotification(actor, updated);
    }

    return updated;
  }

  // ---------------------------------------------------------------------------
  // Itens (D-Ω4C-MANUT-ITEMS) — sub-recurso do agregado. Cada operação valida a POSSE DO PAI via getEntity
  // (404 cross-tenant nativo) antes de tocar a linha. item_type=stock só MARCA (zero movimento de estoque —
  // D-Ω4C-MANUT-STOCK-ITEM-DEFER → PR-10/11).
  // ---------------------------------------------------------------------------

  async listItems(actor: MaintenanceOrderActorContext, maintenanceOrderId: string): Promise<MaintenanceOrderItem[]> {
    const order = await this.getEntity(actor, maintenanceOrderId);
    return this.itemRepository.listByOrder(actor.tenantId, order.id);
  }

  async addItem(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    body: RawRecord,
  ): Promise<MaintenanceOrderItem> {
    return (await this.addItemOrReplay(actor, maintenanceOrderId, body)).item;
  }

  async addItemOrReplay(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    body: RawRecord,
  ): Promise<{ item: MaintenanceOrderItem; replayed: boolean }> {
    const order = await this.getEntity(actor, maintenanceOrderId);

    const itemType: MaintenanceItemType = parseItemType(body.item_type ?? body.itemType);
    const description = parseItemDescription(body.description);
    const unitValue = parseUnitValue(body.unit_value ?? body.unitValue);
    const quantity = parseQuantity(body.quantity);
    const notes = parseOptionalItemNotes(body.notes);
    // Ω4C PR-08b (RN-BAIXA-06) — só o item ESTOQUE baixa; service/product ignoram stock_item_id (sem efeito).
    const stockItemId = itemType === "stock" ? parseOptionalUuid(body.stock_item_id ?? body.stockItemId, "stockItemId") : undefined;
    const clientActionId = parseOptionalUuid(body.client_action_id ?? body.clientActionId, "client_action_id")?.toLowerCase();
    const fingerprint = clientActionId ? createHash("sha256").update(JSON.stringify([actor.userId, order.id, itemType, description, unitValue, quantity, stockItemId ?? null, notes ?? null])).digest("hex") : undefined;
    const findReplay = async (items = this.itemRepository): Promise<MaintenanceOrderItem | undefined> => {
      if (!clientActionId) return undefined;
      const existing = await items.findByClientAction(actor.tenantId, clientActionId);
      if (existing && existing.clientActionFingerprint !== fingerprint) {
        throw new MaintenanceOrderError(409, "MAINTENANCE_ORDER_CONFLICT", "client_action_conflict", "Esta ação já foi usada com outros dados.");
      }
      return existing;
    };
    const replay = await findReplay();
    if (replay) return { item: replay, replayed: true };

    // O id é estável entre as novas tentativas e vincula a baixa à linha da OS.
    const itemId = randomUUID();
    const shouldDecrement = itemType === "stock" && stockItemId !== undefined;
    try {
      const create = async (items: MaintenanceOrderItemRepository, postExit: (input: MaintenanceStockExitInput) => Promise<void>) => {
        // A chave única decide o reenvio antes de consumir saldo.
        const item = await items.create({
          id: itemId,
          tenantId: actor.tenantId,
          maintenanceOrderId: order.id,
          clientActionId,
          clientActionFingerprint: fingerprint,
          itemType,
          description,
          unitValue,
          quantity,
          stockItemId,
          notes,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        });
        if (shouldDecrement) await postExit({ sourceId: itemId, stockItemId, quantity, vehicleId: order.vehicleId });
        return item;
      };
      if (this.references.itemUnit) {
        return await this.references.itemUnit.run(actor, order.id, async (items, postExit, _reverseExit, lockStockItem, lockedOrderStatus) => {
          if (lockedOrderStatus === "concluida") {
            const winner = await findReplay(items);
            if (winner) return { item: winner, replayed: true };
          }
          this.assertOrderItemsOpen(lockedOrderStatus);
          // A FK do INSERT pede KEY SHARE. Pegue FOR UPDATE antes para evitar que inclusões se bloqueiem na promoção.
          if (shouldDecrement) await lockStockItem(stockItemId);
          return { item: await create(items, postExit), replayed: false };
        });
      }
      return await withMemoryMaintenanceOrderLock(actor.tenantId, order.id, async () => {
        const winner = await findReplay();
        if (winner) return { item: winner, replayed: true };
        this.assertOrderItemsOpen((await this.getEntity(actor, order.id)).status);
        try {
          if (shouldDecrement) {
            await this.postStockExit(actor, { sourceId: itemId, stockItemId, quantity, vehicleId: order.vehicleId });
          }
          return { item: await create(this.itemRepository, async () => {}), replayed: false };
        } catch (error) {
          if (shouldDecrement) await this.reverseStockExit(actor, itemId);
          throw error;
        }
      });
    } catch (error) {
      if (this.references.itemUnit && error instanceof MaintenanceItemActionTakenError) {
        const winner = await findReplay();
        if (winner) return { item: winner, replayed: true };
      }
      throw error;
    }
  }

  async updateItem(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    itemId: string,
    body: RawRecord,
  ): Promise<MaintenanceOrderItem> {
    const order = await this.getEntity(actor, maintenanceOrderId);
    const normalizedItemId = parseRequiredUuid(itemId, "itemId");
    const editsStockField = bodyHasField(body, "quantity", "stock_item_id", "stockItemId", "item_type", "itemType");
    const applyUpdate = async (
      items: MaintenanceOrderItemRepository,
      hasActiveStockExit: (id: string) => Promise<boolean>,
    ): Promise<MaintenanceOrderItem> => {
      await this.assertItemBelongsToOrder(items, actor, order.id, normalizedItemId);
      // RN-BAIXA-07: os campos que determinam uma baixa ativa ficam travados.
      if (editsStockField && await hasActiveStockExit(normalizedItemId)) throw stockBaixaLockedError();

      const updated = await items.update({
        tenantId: actor.tenantId,
        itemId: normalizedItemId,
        itemType: parseOptionalItemType(body.item_type ?? body.itemType),
        description: parseOptionalItemDescription(body.description),
        unitValue: parseOptionalUnitValue(body.unit_value ?? body.unitValue),
        quantity: parseOptionalQuantity(body.quantity),
        notes: body.notes === undefined ? undefined : (parseOptionalItemNotes(body.notes) ?? ""),
        updatedBy: actor.userId,
      });

      if (!updated) {
        throw itemNotFoundError();
      }
      return updated;
    };

    if (this.references.itemUnit) {
      return this.references.itemUnit.run(actor, order.id, async (items, _postExit, _reverseExit, _lockStockItem, lockedOrderStatus, hasActiveStockExit) => {
        this.assertOrderItemsOpen(lockedOrderStatus);
        return applyUpdate(items, hasActiveStockExit);
      });
    }
    return withMemoryMaintenanceOrderLock(actor.tenantId, order.id, async () => {
      this.assertOrderItemsOpen((await this.getEntity(actor, order.id)).status);
      return applyUpdate(this.itemRepository, (id) => this.hasActiveStockExit(actor, id));
    });
  }

  async removeItem(
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    itemId: string,
  ): Promise<MaintenanceOrderItem> {
    const order = await this.getEntity(actor, maintenanceOrderId);
    const normalizedItemId = parseRequiredUuid(itemId, "itemId");
    const remove = async (items: MaintenanceOrderItemRepository, reverseExit: (id: string) => Promise<void>) => {
      await this.assertItemBelongsToOrder(items, actor, order.id, normalizedItemId);
      const deleted = await items.softDelete(actor.tenantId, normalizedItemId);
      if (!deleted) throw itemNotFoundError();
      await reverseExit(normalizedItemId);
      return deleted;
    };

    if (this.references.itemUnit) {
      return this.references.itemUnit.run(actor, order.id, async (items, _postExit, reverseExit, _lockStockItem, lockedOrderStatus) => {
        this.assertOrderItemsOpen(lockedOrderStatus);
        return remove(items, reverseExit);
      });
    }
    return withMemoryMaintenanceOrderLock(actor.tenantId, order.id, async () => {
      this.assertOrderItemsOpen((await this.getEntity(actor, order.id)).status);
      return remove(this.itemRepository, (id) => this.reverseStockExit(actor, id));
    });
  }

  private async postStockExit(actor: MaintenanceOrderActorContext, input: MaintenanceStockExitInput): Promise<void> {
    const resolver = this.references.postStockExit;
    if (resolver) {
      await resolver(actor, input);
    }
  }

  private async reverseStockExit(actor: MaintenanceOrderActorContext, itemId: string): Promise<void> {
    const resolver = this.references.reverseStockExit;
    if (resolver) {
      await resolver(actor, itemId);
    }
  }

  private async hasActiveStockExit(actor: MaintenanceOrderActorContext, itemId: string): Promise<boolean> {
    const resolver = this.references.hasActiveStockExit;

    return resolver ? resolver(actor, itemId) : false;
  }

  // GET /maintenance-orders/odometer-suggestion — maior odômetro conhecido da viatura (max fuel/maintenance/traccar).
  // Sem histórico → null (não inventa). A telemetria só participa com `vehicles` E `telemetry` ligados (CA-03);
  // o odômetro nunca regride (CA-05); km manual segue soberano (CA-06). O guard monotônico (422) permanece.
  async odometerSuggestion(
    actor: MaintenanceOrderActorContext,
    vehicleId: string,
  ): Promise<MaintenanceOdometerSuggestion> {
    const normalizedVehicleId = parseRequiredUuid(vehicleId, "vehicleId");
    await this.assertVehicleReference(actor, normalizedVehicleId);

    const [maxMaintenance, maxFuel] = await Promise.all([
      this.repository.maxOdometerForVehicle(actor.tenantId, normalizedVehicleId),
      this.references.maxFuelLogOdometer
        ? this.references.maxFuelLogOdometer(actor, normalizedVehicleId)
        : Promise.resolve(undefined),
    ]);

    const manualCandidates = [maxMaintenance, maxFuel].filter(
      (value): value is number => value !== undefined,
    );
    const manualOdometer = manualCandidates.length > 0 ? Math.max(...manualCandidates) : undefined;
    const manualSource = maxFuel !== undefined && (maxMaintenance === undefined || maxFuel >= maxMaintenance)
      ? "fuel_log"
      : "maintenance_order";

    const { resolveFleetOdometerSuggestion } = await import("./maintenance-order.fleet-odometer.js");

    return resolveFleetOdometerSuggestion(normalizedVehicleId, {
      enabledModulesForTenant: () => this.enabledModulesForTenant(actor),
      listTraccarOdometerSamples: (id) => this.listTraccarOdometerSamples(actor, id),
      manualOdometer,
      manualSource,
    });
  }

  private async enabledModulesForTenant(actor: MaintenanceOrderActorContext): Promise<readonly string[]> {
    const resolver = this.references.enabledModulesForTenant;

    return resolver ? await resolver(actor) : [];
  }

  private async listTraccarOdometerSamples(
    actor: MaintenanceOrderActorContext,
    vehicleId: string,
  ): Promise<readonly TraccarOdometerSample[]> {
    const resolver = this.references.listTraccarOdometerSamples;

    return resolver ? await resolver(actor, vehicleId) : [];
  }

  /**
   * R2.3 — read-only availability seam consumed by work-order.service:resolveVehicle.
   * A vehicle with an ACTIVE maintenance order in `em_execucao` is unavailable.
   */
  async hasActiveMaintenance(actor: MaintenanceOrderActorContext, vehicleId: string): Promise<boolean> {
    return this.repository.hasActiveMaintenance(actor.tenantId, vehicleId);
  }

  private async emitNextDueNotification(
    actor: MaintenanceOrderActorContext,
    order: MaintenanceOrder,
  ): Promise<void> {
    const resolver = this.references.scheduleNextDueNotification;
    if (!resolver || order.nextDueAt === undefined) return;

    // Sem escolha de visibilidade: o lembrete é sempre PRIVADO (o resolver fixa `visibility: 'private'` na
    // fronteira do motor). O efeito de domínio NUNCA faz broadcast tenant-wide (R-Ω4C-PR06).
    await resolver(actor, {
      maintenanceOrderId: order.id,
      notifyAt: order.nextDueAt,
      // DETERMINÍSTICO: a chave de dedupe é a MANUTENÇÃO (adicionar itens/editar não duplica).
      clientActionId: `maintenance-next-due:${order.id}`,
      title: "Próxima manutenção",
      message: `Próxima manutenção da viatura prevista para ${order.nextDueAt.toISOString()}.`,
    });
  }

  private async getEntity(actor: MaintenanceOrderActorContext, maintenanceOrderId: string, repo = this.repository): Promise<MaintenanceOrder> {
    const order = await repo.findById(actor.tenantId, parseRequiredUuid(maintenanceOrderId, "maintenanceOrderId"), actor.userId);

    if (!order) {
      throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
    }

    return order;
  }

  private assertOrderItemsOpen(status: MaintenanceStatus | undefined): void {
    if (status === undefined) {
      throw new MaintenanceOrderError(404, "MAINTENANCE_ORDER_NOT_FOUND", "not_found", "Maintenance order was not found.");
    }
    if (status === "concluida") {
      throw new MaintenanceOrderError(
        409,
        "MAINTENANCE_ORDER_CONFLICT",
        "completed_order_locked",
        "Manutenção concluída: itens, estoque, custo e fornecedor estão fechados.",
      );
    }
  }

  private async assertItemBelongsToOrder(
    items: MaintenanceOrderItemRepository,
    actor: MaintenanceOrderActorContext,
    maintenanceOrderId: string,
    itemId: string,
  ): Promise<MaintenanceOrderItem> {
    const item = await items.findById(actor.tenantId, itemId);
    if (!item || item.maintenanceOrderId !== maintenanceOrderId) {
      throw itemNotFoundError();
    }
    return item;
  }

  // B-FROTA-COMPRAS fatia (a) — `supplierId`/`supplier_id` no corpo: ausente → `undefined` (não mexe); `null`/""
  // → `null` (desfaz o vínculo); UUID → resolvido no tenant do ator ANTES de qualquer escrita. Outro tenant,
  // fora do alcance e inexistente respondem o MESMO 404 (sem distinguir não-encontrado de não-autorizado).
  private async resolveSupplierLink(
    actor: MaintenanceOrderActorContext,
    body: RawRecord,
  ): Promise<MaintenanceResolvedSupplier | null | undefined> {
    const key = Object.hasOwn(body, "supplierId") ? "supplierId" : Object.hasOwn(body, "supplier_id") ? "supplier_id" : null;
    if (key === null) return undefined;
    const raw = body[key];
    if (raw === null || raw === "") return null;
    const supplierId = parseRequiredUuid(raw, "supplierId");
    const resolver = this.references.resolveSupplier;
    const resolved = resolver ? await resolver(actor, supplierId) : null;
    if (!resolved || resolved.id !== supplierId) throw supplierNotFoundError();
    return resolved;
  }

  private async assertVehicleReference(actor: MaintenanceOrderActorContext, vehicleId: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId) : false;

    if (!exists) {
      throw new MaintenanceOrderError(
        400,
        "MAINTENANCE_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }

  // R1.2 — odometer is optional; when provided it must be >= the highest already recorded for the vehicle across
  // BOTH maintenance_orders AND fuel_logs.
  private async assertOdometerMonotonic(
    actor: MaintenanceOrderActorContext,
    vehicleId: string,
    odometer: number,
  ): Promise<void> {
    const [maxMaintenance, maxFuel, modules] = await Promise.all([
      this.repository.maxOdometerForVehicle(actor.tenantId, vehicleId),
      this.references.maxFuelLogOdometer ? this.references.maxFuelLogOdometer(actor, vehicleId) : Promise.resolve(undefined),
      this.enabledModulesForTenant(actor),
    ]);

    const normalizedModules = normalizeModuleKeys(modules);
    let maxTraccarOdometer: number | undefined;
    if (normalizedModules.includes("vehicles") && normalizedModules.includes("telemetry")) {
      const samples = await this.listTraccarOdometerSamples(actor, vehicleId);
      const values = samples.map(traccarSampleKm).filter((value) => value > 0);
      maxTraccarOdometer = values.length > 0 ? Math.max(...values) : undefined;
    }

    if (maxTraccarOdometer !== undefined && odometer < maxTraccarOdometer) {
      throw new MaintenanceOrderError(
        422,
        "MAINTENANCE_INVALID",
        "odometer_regressive",
        `Odômetro (${odometer}) deve ser ≥ à maior amostra válida do Traccar (${maxTraccarOdometer}).`,
      );
    }

    const candidates = [maxMaintenance, maxFuel].filter((value): value is number => value !== undefined);
    if (candidates.length === 0) return;

    const maxOdometer = Math.max(...candidates);
    if (odometer < maxOdometer) {
      throw new MaintenanceOrderError(
        422,
        "MAINTENANCE_INVALID",
        "odometer_regressive",
        `Odômetro (${odometer}) deve ser ≥ ao último registrado (${maxOdometer}) para a viatura.`,
      );
    }
  }

  private assertCompletionRequirements(cost: number | undefined, completedAt: Date | undefined): void {
    if (cost === undefined || cost < 0 || completedAt === undefined) {
      throw new MaintenanceOrderError(
        422,
        "MAINTENANCE_INVALID",
        "completion_requires_cost_and_date",
        "Para concluir a manutenção é obrigatório informar o custo (≥ 0) e a data de conclusão.",
      );
    }
  }
}

export class MaintenanceItemActionTakenError extends Error {}

function itemNotFoundError(): MaintenanceOrderError {
  return new MaintenanceOrderError(404, "MAINTENANCE_ITEM_NOT_FOUND", "not_found", "Maintenance order item was not found.");
}

/** Ω4C PR-08b (RN-BAIXA-07) — o item tem uma baixa de estoque ATIVA; exclua-o (reverte a baixa) antes de editar. */
function stockBaixaLockedError(): MaintenanceOrderError {
  return new MaintenanceOrderError(
    409,
    "MAINTENANCE_ITEM_CONFLICT",
    "stock_baixa_locked",
    "Existe uma baixa de estoque ATIVA neste item — exclua o item (reverte a baixa) antes de editar quantidade/item/tipo.",
  );
}

/** Ω4C PR-08b — a chave está PRESENTE no corpo (mesmo `null`): a trava dispara em setar OU limpar o campo. */
function bodyHasField(body: RawRecord, ...keys: string[]): boolean {
  return keys.some((key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined);
}

// Totais DERIVADOS server-side (D-Ω4C-MANUT-TOTALS-DERIVED): SERVIÇO→totalServices, PRODUTO+ESTOQUE→totalProducts
// (ESTOQUE é peça física), total=soma. lineTotal por item = unit_value × quantity (arredondado 2 casas). Nunca
// persistidos; o cliente nunca envia total.
export function computeTotals(items: readonly MaintenanceOrderItem[]): MaintenanceOrderTotals {
  if (items.length === 0) return EMPTY_TOTALS;

  let totalServices = 0;
  let totalProducts = 0;
  for (const item of items) {
    const lineTotal = computeLineTotal(item.unitValue, item.quantity);
    if (item.itemType === "service") {
      totalServices += lineTotal;
    } else {
      totalProducts += lineTotal;
    }
  }
  totalServices = roundMoney(totalServices);
  totalProducts = roundMoney(totalProducts);
  return {
    totalServices,
    totalProducts,
    total: roundMoney(totalServices + totalProducts),
    itemCount: items.length,
  };
}

function maintenancePayableCost(order: MaintenanceOrder, lines: readonly MaintenanceOrderItem[], legacy: boolean): FleetCost {
  const amount = lines.length === 0 ? order.cost ?? 0 : computeTotals(lines.filter((line) => line.itemType !== "stock")).total;
  const incurredAt = order.completedAt ?? order.createdAt;
  return {
    sourceType: "maintenance_order", sourceId: order.id, vehicleId: order.vehicleId, legacy,
    active: order.isActive, eligible: !order.expenseItemId && order.status === "concluida" && order.completedAt !== undefined,
    amount, partyId: order.supplierId, partyName: order.supplier ?? "Oficina não informada",
    incurredAt, dueDate: incurredAt, description: "Manutenção da frota",
  };
}

function isReviewableMaintenanceCost(cost: FleetCost): boolean {
  return cost.active && cost.eligible && cost.amount > 0;
}

const memoryOrderWrites = new Map<string, Promise<void>>();

async function withMemoryMaintenanceOrderLock<T>(tenantId: string, orderId: string, work: () => Promise<T>): Promise<T> {
  const key = `${tenantId}:${orderId}`;
  const previous = memoryOrderWrites.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  memoryOrderWrites.set(key, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (memoryOrderWrites.get(key) === tail) memoryOrderWrites.delete(key);
  }
}

const memoryRepository = new InMemoryMaintenanceOrderRepository(async (tenantId, damageId, vehicleId) => {
  const { hasActiveMemoryDamageForVehicle } = await import("../damages/damage.service.js");
  return hasActiveMemoryDamageForVehicle(tenantId, damageId, vehicleId);
});
const memoryItemRepository = new InMemoryMaintenanceOrderItemRepository();
let defaultServicePromise: Promise<MaintenanceOrderService> | undefined;

export function createMemoryMaintenanceOrderService(): MaintenanceOrderService {
  const references = createDefaultReferenceResolvers();
  const costUnit: MaintenanceCostUnit = {
    async run(actor, orderIds, work) {
      const modules = await references.enabledModulesForTenant?.(actor);
      if (!modules?.includes("finance")) return work(memoryRepository, memoryItemRepository);

      const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
      const unit = await createDefaultFinancialUnitOfWork();
      return unit.run(actor.tenantId, async (finance) => {
        const before = await Promise.all(orderIds.map((id) => memoryRepository.findById(actor.tenantId, id)));
        try {
          return await work(memoryRepository, memoryItemRepository, finance);
        } catch (error) {
          for (const order of before) if (order) memoryRepository.restoreForCostUnit(order);
          throw error;
        }
      });
    },
  };
  return new MaintenanceOrderService(memoryRepository, { ...references, costUnit }, memoryItemRepository);
}

export function getMemoryMaintenanceOrderRepositoryForTests(): InMemoryMaintenanceOrderRepository {
  return memoryRepository;
}

export function getMemoryMaintenanceOrderItemRepositoryForTests(): InMemoryMaintenanceOrderItemRepository {
  return memoryItemRepository;
}

export async function createDefaultMaintenanceOrderService(): Promise<MaintenanceOrderService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryMaintenanceOrderService();
  }

  defaultServicePromise ??= createPrismaMaintenanceOrderService();

  return defaultServicePromise;
}

export function resetMaintenanceOrderRuntimeForTests(): void {
  memoryRepository.reset();
  memoryItemRepository.reset();
  defaultServicePromise = undefined;
}

/**
 * Returns the SAME repository the default service reads/writes: the shared in-memory singleton in memory mode
 * (so API-created orders are visible), or the Prisma-backed repository in `prisma` mode. Used by the fleet-alerts
 * orchestrator to run the R2.2 "maintenance due" producer without hand-rolling a repository.
 */
export async function createDefaultMaintenanceOrderRepository(): Promise<MaintenanceOrderRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryRepository;
  }

  const { createPrismaMaintenanceOrderRepository } = await import("./maintenance-order-prisma.repository.js");

  return createPrismaMaintenanceOrderRepository();
}

async function createPrismaMaintenanceOrderService(): Promise<MaintenanceOrderService> {
  const { createPrismaMaintenanceOrderRepository } = await import("./maintenance-order-prisma.repository.js");
  const { createPrismaMaintenanceOrderItemRepository } = await import("./maintenance-order-item-prisma.repository.js");
  const { PrismaMaintenanceCostUnit } = await import("./maintenance-cost-unit.js");
  const { PrismaMaintenanceItemUnit } = await import("./maintenance-order-item-unit.js");
  const { prisma } = await import("../../database/prisma.js");
  const [repository, itemRepository] = await Promise.all([
    createPrismaMaintenanceOrderRepository(),
    createPrismaMaintenanceOrderItemRepository(),
  ]);

  return new MaintenanceOrderService(repository, {
    ...createDefaultReferenceResolvers(),
    itemUnit: new PrismaMaintenanceItemUnit(prisma),
    costUnit: new PrismaMaintenanceCostUnit(prisma),
  }, itemRepository);
}

/**
 * Builds tenant-scoped resolvers over the vehicles / fuel-logs / scheduled-notifications default services. In
 * memory mode these share the same singletons the corresponding routes use, so an API-created vehicle, fuel log
 * or notification is visible here.
 */
function supplierNotFoundError(): MaintenanceOrderError {
  return new MaintenanceOrderError(404, "MAINTENANCE_SUPPLIER_NOT_FOUND", "supplier_not_found", "Supplier was not found.");
}

/** Porta mínima do serviço de fornecedores usada pelo resolvedor (o `get` com tenant-first e alcance). */
export type MaintenanceSupplierLookup = {
  get(actor: MaintenanceOrderActorContext, supplierId: string): Promise<{ readonly id: string; readonly name: string }>;
};

/**
 * B-FROTA-COMPRAS fatia (a) — resolvedor do fornecedor TIPADO sobre o serviço de fornecedores (tenant-first +
 * visibilidade por alcance, a mesma da rota /suppliers). Só o "não encontrado"/"id inválido" do fornecedor vira
 * `null`; qualquer outro erro PROPAGA (nunca 404 falso). `import()` dinâmico: sem aresta estática nova.
 */
export function createSupplierReferenceResolver(
  resolveLookup: () => Promise<MaintenanceSupplierLookup>,
): NonNullable<MaintenanceOrderReferenceResolvers["resolveSupplier"]> {
  return async (actor, id) => {
    const { SupplierError } = await import("../suppliers/supplier.types.js");
    const lookup = await resolveLookup();
    try {
      const supplier = await lookup.get(actor, id);
      return { id: supplier.id, name: supplier.name };
    } catch (error) {
      if (error instanceof SupplierError && (error.statusCode === 404 || error.statusCode === 400)) return null;
      throw error;
    }
  };
}

function createDefaultReferenceResolvers(): MaintenanceOrderReferenceResolvers {
  return {
    resolveSupplier: createSupplierReferenceResolver(async () => {
      const { createDefaultSupplierService } = await import("../suppliers/supplier.service.js");
      return createDefaultSupplierService();
    }),
    // Abrir manutenção tira a viatura de uso e a sugestão mostra a quilometragem dela: só no alcance da pessoa.
    resolveVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        await service.getVisible(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    resolveWorkshopVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        await service.getVisible(actor, id);
        return true;
      } catch (error) {
        const e = error as { statusCode?: number };
        if (e.statusCode === 404 || e.statusCode === 400) return false;
        throw error;
      }
    },
    resolveWorkshopSupplier: async (actor, id) => {
      try {
        const { createDefaultSupplierService } = await import("../suppliers/supplier.service.js");
        return (await (await createDefaultSupplierService()).get(actor, id)).isWorkshop;
      } catch (error) {
        const e = error as { statusCode?: number };
        if (e.statusCode === 404 || e.statusCode === 400) return false;
        throw error;
      }
    },
    maxFuelLogOdometer: async (actor, vehicleId) => {
      try {
        const service = await createDefaultFuelLogService();

        return await service.getMaxOdometerForVehicle(actor, vehicleId);
      } catch {
        return undefined;
      }
    },
    // B-FROTA-TRACCAR-KM — módulos provisionados da organização (formas canônicas). Emula o MEU gate de módulos
    // (module-gate.middleware.ts): a telemetria só participa da sugestão quando `vehicles` E `telemetry` estão ON.
    enabledModulesForTenant: async (actor) => {
      try {
        const { createCoreSaasService } = await import("../core-saas/core-saas-runtime.js");
        const { normalizeModuleKeys } = await import("../platform/platform-modules.service.js");
        const core = await createCoreSaasService();
        const tenant = await core.getTenantForActor(actor.tenantId, actor.tenantId);

        return normalizeModuleKeys(tenant.modules);
      } catch {
        // Fixtures legadas e modo memória podem não provisionar o tenant no Core SaaS.
        // Falha fechada para telemetria: sem catálogo comprovado, Traccar não participa.
        return [];
      }
    },
    // B-FROTA-TRACCAR-KM — amostras de telemetria POR VIATURA (maior odômetro Traccar válido). Só existe em
    // modo Prisma (a telemetria é fato do banco); em memória devolve vazio → a sugestão fica no manual.
    listTraccarOdometerSamples: async (actor, vehicleId) => {
      try {
        const { listVehicleTraccarOdometerSamplesPrisma } = await import(
          "./maintenance-order.fleet-odometer.js"
        );
        const { withTenantRls } = await import("../../database/rls.js");
        const { prisma } = await import("../../database/prisma.js");

        return await withTenantRls(prisma, actor.tenantId, (tx) =>
          listVehicleTraccarOdometerSamplesPrisma(tx, actor.tenantId, vehicleId),
        );
      } catch {
        return [];
      }
    },
    // Efeito de domínio (service→service): cria a ScheduledNotification via o motor PR-04. O ator de manutenção
    // casa com ScheduledNotificationActorContext e é repassado direto — NÃO exige `notifications:create` do usuário.
    // Justamente por isso o lembrete é FIXADO como `visibility: 'private'` aqui: um portador de
    // `maintenance_orders:create` SEM `notifications:create` jamais dispara broadcast tenant-wide (R-Ω4C-PR06). O
    // broadcast deliberado (public/custom) continua exigindo `notifications:create` via POST /notifications/scheduled.
    scheduleNextDueNotification: async (actor, input) => {
      const service = await createDefaultScheduledNotificationService();
      await service.create(actor, {
        title: input.title,
        message: input.message,
        notify_at: input.notifyAt,
        visibility: "private",
        source_type: "maintenance_item",
        source_id: input.maintenanceOrderId,
        client_action_id: input.clientActionId,
      });
    },
    // Ω4C PR-08b — baixa de estoque do item Tipo=ESTOQUE via InventoryService (service→service, sem
    // `stock_movements:create` do usuário — espelha scheduleNextDueNotification acima). O sourceType é FIXADO em
    // `maintenance_item` e o erro do seam (409 insufficient_balance) PROPAGA. `import()` DINÂMICO evita aresta
    // estática de ciclo (inventory→work-orders→maintenance já é ciclo lazy).
    postStockExit: async (actor, input) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();
      await service.createExitForSource(actor, {
        sourceType: "maintenance_item",
        sourceId: input.sourceId,
        itemId: input.stockItemId,
        quantity: input.quantity,
        vehicleId: input.vehicleId,
      });
    },
    reverseStockExit: async (actor, itemId) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();
      await service.removeExitForSource(actor, "maintenance_item", itemId);
    },
    hasActiveStockExit: async (actor, itemId) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();

      return (await service.findExitBySource(actor, "maintenance_item", itemId)) !== undefined;
    },
  };
}
