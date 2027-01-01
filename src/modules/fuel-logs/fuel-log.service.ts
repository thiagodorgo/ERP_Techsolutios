import { randomUUID } from "node:crypto";
import { deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { accountInactiveError, currencyMismatchError } from "../financial-entries/financial-entry.repository.js";
import { periodClosedError, titleNotFoundError } from "../financial-titles/financial-title.repository.js";
import { FinancialTitleError, type FinancialTitle } from "../financial-titles/financial-title.types.js";
import { assertFleetTitleUnsettled, reconcileFleetCostInUnit } from "../fleet-finance/fleet-cost-link.js";
import {
  confirmReviewedPayable, fleetPayableSnapshot, isFleetPayableReviewPending, parseFleetPayableSelection, requireFleetPayableReview,
} from "../fleet-finance/fleet-payable-review.js";
import { fleetCardDueDate } from "../fleet-cards/fleet-card.rules.js";
import type { FleetCard } from "../fleet-cards/fleet-card.types.js";
import type { FleetCost } from "../fleet-finance/fleet-cost.types.js";
import { parseBusinessDate } from "../../config/business-time.js";
import { registerMemoryFuelOwnerReader } from "../fleet-finance/fleet-cost-owner.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { assertFuelPaymentReach, fuelPaymentRequired, readFuelPayment, settleFuelPayment } from "./fuel-log-payment.js";

import { env } from "../../config/env.js";
import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { createCoreSaasService } from "../core-saas/core-saas-runtime.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { stockBaixaReversedError } from "../inventory/inventory.types.js";
import { createDefaultSupplierService } from "../suppliers/supplier.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { computeEfficiency } from "./fuel-log.efficiency.js";
import {
  InMemoryFuelLogRepository,
  type FuelLogRepository,
} from "./fuel-log.repository.js";
import type {
  CreateFuelLogInput,
  CreateFuelLogOutcome,
  FuelLog,
  FuelLogActorContext,
  FuelLogFilters,
  FuelLogSummary,
  FuelLogWithEfficiency,
  FuelPaymentMode,
  ListFuelLogsInput,
  ListFuelLogsWithEfficiencyResult,
  StationType,
  UpdateFuelLogInput,
} from "./fuel-log.types.js";
import { DEFAULT_FUEL_TYPE, DEFAULT_STATION_TYPE, FUEL_PAYMENT_MODES, FuelLogActionTakenError, FuelLogError } from "./fuel-log.types.js";
import {
  buildFuelLogFingerprint,
  parseFuelType,
  parseFueledAt,
  parseLimit,
  parseLiters,
  parseOdometer,
  parseOffset,
  parseOptionalDate,
  parseOptionalFuelType,
  parseOptionalLiters,
  parseOptionalNotes,
  parseOptionalOdometer,
  parseOptionalSearch,
  parseOptionalStation,
  parseOptionalStationType,
  parseOptionalTotalValue,
  parseOptionalUuid,
  parseRequiredUuid,
  parseStationType,
  parseTotalValue,
  readOptionalBoolean,
} from "./fuel-log.validators.js";

/** Ω4C PR-05 — fornecedor resolvido do módulo suppliers (tenant-scoped): existência p/ validação +
 * nome p/ label §2.8. `null` = não pertence a este tenant / não existe. */
type ResolvedSupplier = { readonly id: string; readonly name: string };

type RawRecord = Record<string, unknown>;

function readFuelLogFilters(actor: FuelLogActorContext, query: RawRecord): FuelLogFilters {
  const paymentMode = query.payment_mode ?? query.paymentMode;
  if (paymentMode !== undefined && !FUEL_PAYMENT_MODES.includes(paymentMode as FuelPaymentMode)) {
    throw new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_payment_mode", "Forma de pagamento inválida.");
  }
  return {
    tenantId: actor.tenantId,
    visibleTo: actor.userId,
    vehicleId: parseOptionalUuid(query.vehicle_id ?? query.vehicleId, "vehicleId"),
    station: parseOptionalStation(query.station),
    paymentMode: paymentMode as FuelPaymentMode | undefined,
    from: parseOptionalDate(query.from, "from"),
    to: parseOptionalDate(query.to, "to"),
    isActive: readOptionalBoolean(query.is_active ?? query.isActive),
    search: parseOptionalSearch(query.search),
  };
}

/**
 * Tenant-scoped lookup used to validate the required `vehicle_id` reference.
 * Mirrors the work-order reference resolver: the resolver receives the acting
 * tenant context, so a cross-tenant / missing id resolves to "not found" and is
 * rejected as an invalid reference (400).
 */
/**
 * Ω4C PR-08b — o contrato NÃO-AMPLIFICADOR da baixa: o abastecimento só informa QUAL item e a quantidade TRAVADA
 * (liters). O seam do inventory FIXA tipo/custódia/reason/source (o consumidor nunca escolhe). `sourceId` = o id
 * PRÉ-GERADO do fuel_log.
 */
export type FuelLogStockExitInput = {
  readonly sourceId: string;
  readonly stockItemId: string;
  readonly quantity: number;
  readonly vehicleId?: string;
};

/** B-FROTA-INTERLIGADA F0a — o que um ato de abastecimento pode fazer, tudo na mesma transação. */
export type FuelLogUnit = {
  readonly fuelLogs: FuelLogRepository;
  readonly finance?: FinancialUowContext;
  /** O pátio de base que a viatura tinha no dia do gasto. */
  readonly readVehicleBaseYard?: (vehicleId: string, day: Date) => Promise<string | undefined>;
  /** O cartão da frota, preso até o fim do ato: a regra que calculou o vencimento é a que valia na gravação. */
  readonly lockFleetCard?: (fleetCardId: string) => Promise<FleetCard | undefined>;
  readonly requireOpenDrawer?: (yardId: string, accountId: string) => Promise<void>;
  readonly validatePaymentAccount?: (accountId: string, currency: string) => Promise<void>;
  /** Apenas no dublê em memória: verifica chave antes de baixar. Prisma trava estoque primeiro. */
  readonly createBeforeStock?: boolean;
  readonly postExit: (input: FuelLogStockExitInput) => Promise<void>;
  /** Devolve o combustível ao tanque. Sem baixa ativa, não faz nada. */
  readonly reverseExit: (fuelLogId: string) => Promise<void>;
  /** Este abastecimento já baixou e já devolveu? */
  readonly hasReversedExit: (fuelLogId: string) => Promise<boolean>;
};

export interface FuelLogUnitOfWork {
  run<T>(actor: FuelLogActorContext, work: (unit: FuelLogUnit) => Promise<T>): Promise<T>;
}

export type FuelLogReferenceResolvers = {
  /** B-FROTA-INTERLIGADA F0a — abastecimento e estoque num ato só (produção). Ausente: modo em memória e RDV. */
  readonly unit?: FuelLogUnitOfWork;
  readonly isActiveOperator?: (actor: FuelLogActorContext, id: string) => Promise<boolean>;
  /** `workOrderId`: a OS em que a viatura emprestada rodou, quando informada. */
  readonly resolveVehicle?: (actor: FuelLogActorContext, id: string, workOrderId?: string) => Promise<boolean>;
  readonly readVehicleBaseYard?: (actor: FuelLogActorContext, id: string, day: Date) => Promise<string | undefined>;
  readonly readFleetCard?: (actor: FuelLogActorContext, id: string) => Promise<FleetCard | undefined>;
  /**
   * Ω4C PR-05 — resolve o fornecedor no tenant do ator (espelha resolveVehicle). Devolve o registro
   * (id+nome) quando existe no tenant, ou `null` (cross-tenant / inexistente) → 400 na fronteira.
   */
  readonly resolveSupplier?: (actor: FuelLogActorContext, id: string) => Promise<ResolvedSupplier | null>;
  /**
   * Ω4C PR-08b — EFEITO DE DOMÍNIO service→service (como scheduleNextDueNotification do PR-06): posta a baixa de
   * estoque do abastecimento INTERNO no InventoryService. NÃO exige `stock_movements:create` do usuário (o gate é
   * `fuel_logs:create`). O erro do seam (409 insufficient_balance / 422 item_not_fuel) PROPAGA (não é engolido).
   */
  readonly postStockExit?: (actor: FuelLogActorContext, input: FuelLogStockExitInput) => Promise<void>;
  /** Ω4C PR-08b — estorno compensatório da baixa (desativar o abastecimento). No-op idempotente. */
  readonly reverseStockExit?: (actor: FuelLogActorContext, fuelLogId: string) => Promise<void>;
  /** Ω4C PR-08b — existe baixa ATIVA (não estornada) desta fonte? (trava de edição RN-BAIXA-07 + badge). */
  readonly hasActiveStockExit?: (actor: FuelLogActorContext, fuelLogId: string) => Promise<boolean>;
  /** Maior amostra Traccar válida, já limitada ao tenant e à viatura. */
  readonly maxTraccarOdometer?: (actor: FuelLogActorContext, vehicleId: string) => Promise<number | undefined>;
};

function toFuelCost(log: FuelLog, supplierName?: string, options?: { readonly launchLegacy?: boolean; readonly yardId?: string }): FleetCost {
  return {
    sourceType: "fuel_log", sourceId: log.id, active: log.isActive, amount: log.totalValue,
    eligible: log.stationType !== "internal" && log.paymentMode !== "internal" && log.paymentMode !== "expense_report",
    legacy: log.paymentMode === undefined || log.paymentMode === "not_informed",
    partyId: log.supplierId, partyName: supplierName ?? "Posto não informado",
    incurredAt: log.fueledAt, dueDate: parseBusinessDate(log.paymentDueDate ?? log.fueledAt),
    description: "Abastecimento da frota", launchLegacy: options?.launchLegacy, yardId: options?.yardId,
  };
}

function isFuelPayableReviewCandidate(log: FuelLog): boolean {
  return log.isActive && log.stationType === "external" && log.totalValue > 0 &&
    (log.paymentMode === undefined || log.paymentMode === "not_informed" ||
      log.paymentMode === "on_account" || log.paymentMode === "fleet_card");
}

function isFuelSettlementReviewCandidate(log: FuelLog): boolean {
  return log.isActive && log.stationType === "external" && log.totalValue > 0 && log.paymentMode === "paid_now";
}

async function readFuelReviewCost(
  finance: FinancialUowContext,
  log: FuelLog,
): Promise<FleetCost | undefined> {
  if (!isFuelPayableReviewCandidate(log) || !log.paymentDueDate) return undefined;
  const supplier = log.supplierId ? await finance.suppliers.findById(log.tenantId, log.supplierId) : undefined;
  return toFuelCost(log, supplier?.name);
}

function fuelReviewSummary(log: FuelLog) {
  return {
    id: log.id, sourceType: "fuel_log", incurredAt: log.fueledAt.toISOString(),
    amountCents: Math.round(log.totalValue * 100),
  };
}

export class FuelLogService {
  constructor(
    private readonly repository: FuelLogRepository,
    private readonly references: FuelLogReferenceResolvers = {},
    private readonly reachUsers: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  /** Dublê transacional em memória; concorrência e rollback do banco são testados em -db. */
  async runMemoryUnit<T>(actor: FuelLogActorContext, work: (unit: FuelLogUnit) => Promise<T>, financeEnabled: boolean): Promise<T> {
    if (!financeEnabled || !(this.repository instanceof InMemoryFuelLogRepository)) return this.unitWithoutTransaction.run(actor, work);
    const repo = this.repository;
    const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
    const financial = await createDefaultFinancialUnitOfWork();
    return financial.run(actor.tenantId, async (ctx) => {
      const before = new Map<string, FuelLog | undefined>();
      const { getMemoryInventoryRepositoryForTests } = await import("../inventory/inventory.service.js");
      const inventory = getMemoryInventoryRepositoryForTests();
      const stockBefore = new Map<string, ReturnType<typeof inventory.snapshotSourceForUow>>();
      const captureStock = (sourceId: string) => {
        if (!stockBefore.has(sourceId)) stockBefore.set(sourceId, inventory.snapshotSourceForUow(actor.tenantId, "fuel_log", sourceId));
      };
      try {
        return await this.unitWithoutTransaction.run(actor, (unit) => {
          const fuelLogs = new Proxy(unit.fuelLogs, { get(target, key) {
            if (key === "create") return async (input: CreateFuelLogInput) => {
              if (input.clientActionId) {
                const existing = await target.list({ tenantId: input.tenantId, clientActionId: input.clientActionId, limit: 1, offset: 0 });
                if (existing.items.length) throw new FuelLogActionTakenError();
              }
              const old = input.id ? await target.findById(input.tenantId, input.id) : undefined;
              const created = await target.create(input);
              if (!before.has(created.id)) before.set(created.id, old);
              return created;
            };
            if (key === "update") return async (input: UpdateFuelLogInput) => {
              if (!before.has(input.fuelLogId)) before.set(input.fuelLogId, await target.findById(input.tenantId, input.fuelLogId));
              return target.update(input);
            };
            const value: unknown = target[key as keyof typeof target];
            return typeof value === "function" ? value.bind(target) : value;
          } });
          return work({ ...unit, fuelLogs, finance: ctx, createBeforeStock: true,
            validatePaymentAccount: async (accountId, currency) => {
              const { createMemoryFinancialAccountService } = await import("../financial-accounts/financial-account.service.js");
              const account = await createMemoryFinancialAccountService().get(actor, accountId);
              if (!account.isActive) throw accountInactiveError();
              if (account.currency !== currency) throw currencyMismatchError();
            },
            postExit: async (input) => { captureStock(input.sourceId); await unit.postExit(input); },
            reverseExit: async (sourceId) => { captureStock(sourceId); await unit.reverseExit(sourceId); },
          });
        });
      } catch (error) {
        for (const [sourceId, snapshot] of stockBefore) inventory.restoreSourceForUow(actor.tenantId, "fuel_log", sourceId, snapshot);
        for (const [id, row] of [...before.entries()].reverse()) repo.restoreOneForUow(actor.tenantId, id, row);
        throw error;
      }
    });
  }

  async list(actor: FuelLogActorContext, query: RawRecord): Promise<ListFuelLogsWithEfficiencyResult> {
    const input: ListFuelLogsInput = {
      ...readFuelLogFilters(actor, query),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    const result = await this.repository.list(input);
    const items = await this.attachEfficiencyToPage(actor, result.items);

    return {
      items,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
    };
  }

  async summary(actor: FuelLogActorContext, query: RawRecord): Promise<FuelLogSummary> {
    return this.repository.summarize(readFuelLogFilters(actor, query));
  }

  async create(actor: FuelLogActorContext, body: RawRecord): Promise<FuelLogWithEfficiency> {
    return (await this.createOrReplay(actor, body)).entry;
  }

  /** Entrada interna usada pelo lançamento originado de um relatório de despesas. */
  async createFromExpenseReport(actor: FuelLogActorContext, body: RawRecord): Promise<FuelLogWithEfficiency> {
    return this.createNew(actor, body, undefined, "expense_report");
  }

  /**
   * B-FROTA-INTERLIGADA F0a — com `client_action_id`, o mesmo pedido enviado de novo (em sequência, em corrida ou depois de
   * a resposta se perder) devolve o abastecimento já gravado e não baixa o estoque outra vez. Mesma chave com outro
   * conteúdo ou outra pessoa → 409 `client_action_conflict`, sem dado do outro lançamento. Sem chave: cada pedido é um
   * abastecimento.
   */
  async createOrReplay(actor: FuelLogActorContext, body: RawRecord): Promise<CreateFuelLogOutcome> {
    const due = body.payment_due_date ?? body.paymentDueDate;
    if (due !== undefined && (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(`${due}T00:00:00Z`)) || new Date(`${due}T00:00:00Z`).toISOString().slice(0, 10) !== due)) {
      throw new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_payment_due_date", "Vencimento inválido.");
    }
    const paymentMode = body.payment_mode ?? body.paymentMode;
    if (paymentMode !== undefined && !["on_account", "paid_now", "fleet_card", "internal"].includes(paymentMode as string)) {
      throw new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_payment_mode", "Forma de pagamento inválida.");
    }
    const payment = readFuelPayment(body);
    if (payment && (paymentMode !== "paid_now" || !actor.permissions.includes("financial_entries:create"))) {
      throw new FuelLogError(403, "FUEL_LOG_INVALID", "fuel_payment_forbidden", "A baixa à vista exige permissão de pagamento do Financeiro.");
    }
    const key = readClientActionKey(actor, body, payment);
    if (payment && !key) {
      throw new FuelLogError(400, "FUEL_LOG_INVALID", "client_action_id_required", "Informe a chave do pedido para registrar a baixa à vista.");
    }

    // A repetição vem ANTES das demais validações: o pedido já gravado não volta a ser julgado pelo hodômetro de agora.
    const recorded = key ? await this.findRecorded(actor, key) : undefined;
    if (recorded) return { entry: recorded, replayed: true };

    try {
      return { entry: await this.createNew(actor, body, key, undefined, payment), replayed: false };
    } catch (error) {
      // Corrida: o mesmo pedido gravou primeiro e o nosso foi desfeito inteiro (a releitura é fora da transação). Vale para
      // qualquer recusa: com o tanque no fim, o segundo envio esbarra no saldo que o primeiro acabou de usar.
      const winner = key ? await this.findRecorded(actor, key) : undefined;
      if (winner) return { entry: winner, replayed: true };
      throw error instanceof FuelLogActionTakenError ? clientActionConflictError() : error;
    }
  }

  private async findRecorded(actor: FuelLogActorContext, key: ClientActionKey): Promise<FuelLogWithEfficiency | undefined> {
    const { items } = await this.repository.list({
      tenantId: actor.tenantId,
      clientActionId: key.clientActionId,
      limit: 1,
      offset: 0,
    });
    const recorded = items[0];
    if (!recorded) return undefined;
    if (recorded.clientActionFingerprint !== key.clientActionFingerprint) throw clientActionConflictError();

    const entry = await this.withEfficiency(actor, recorded);
    if ((recorded.paymentMode !== "on_account" && recorded.paymentMode !== "paid_now") || !this.references.unit) return entry;
    const accountingPosting = await this.references.unit.run(actor, async ({ finance }) => {
      const title = await finance?.titles.findActiveBySource(actor.tenantId, "fuel_log", recorded.id, "payable");
      return fuelAccountingPosting(recorded, title);
    });
    return { ...entry, accountingPosting };
  }

  private async createNew(
    actor: FuelLogActorContext,
    body: RawRecord,
    key: ClientActionKey | undefined,
    internalPaymentMode?: "expense_report",
    payment?: ReturnType<typeof readFuelPayment>,
  ): Promise<FuelLogWithEfficiency> {
    if (payment && !this.references.unit) {
      throw new FuelLogError(422, "FUEL_LOG_INVALID", "fuel_payment_unavailable", "A baixa exige uma unidade financeira.");
    }
    const vehicleId = parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    const workOrderId = parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId");
    await this.assertVehicleReference(actor, vehicleId, workOrderId);

    const odometer = parseOdometer(body.odometer);
    // RN-ABA-05 — "desconsiderar último KM": override TRANSIENTE (não persistido) que bypassa o guard
    // monotônico (1º abastecimento / correção). Sem a flag, odômetro regressivo continua 422.
    const ignorePreviousOdometer =
      readOptionalBoolean(body.ignore_previous_odometer ?? body.ignorePreviousOdometer) ?? false;
    await this.assertOdometerMonotonic(actor, vehicleId, odometer, !ignorePreviousOdometer);

    // RN-ABA-01/02 — posto interno/externo + fornecedor. EXTERNO explícito exige supplier (422); INTERNO
    // proíbe supplier (422); supplier cross-tenant/inexistente → 400 (resolver server-side).
    const stationTypeProvided = hasBodyValue(body, "station_type", "stationType");
    const stationType = parseStationType(body.station_type ?? body.stationType, DEFAULT_STATION_TYPE);

    // Ω4C PR-08b (RN-BAIXA-06) — a baixa só existe no abastecimento INTERNO. EXTERNO + stock_item_id → 422
    // (verificado ANTES de resolver o fornecedor: a incompatibilidade de escopo não depende do supplier).
    const stockItemId = parseOptionalUuid(body.stock_item_id ?? body.stockItemId, "stockItemId");
    if (stockItemId !== undefined && stationType !== "internal") {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "stock_item_not_allowed_for_external",
        "Abastecimento EXTERNO não baixa estoque (stock_item_id só no INTERNO).",
      );
    }

    const supplierId = parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId");
    const resolved = await this.resolveStationAndSupplier(actor, {
      stationType,
      stationTypeExplicit: stationTypeProvided,
      supplierId,
    });

    const liters = parseLiters(body.liters);

    const fuelLogId = randomUUID();
    const fueledAt = parseFueledAt(body.fueled_at ?? body.fueledAt);
    const fleetCardId = parseOptionalUuid(body.fleet_card_id ?? body.fleetCardId, "fleetCardId")?.toLowerCase();
    const effectivePaymentMode = (internalPaymentMode ?? body.payment_mode ?? body.paymentMode ?? (resolved.stationType === "internal" ? "internal" : "on_account")) as import("./fuel-log.types.js").FuelPaymentMode;
    if (!internalPaymentMode && ((resolved.stationType === "external" && effectivePaymentMode === "internal") || (resolved.stationType === "internal" && effectivePaymentMode !== "internal"))) {
      throw new FuelLogError(422, "FUEL_LOG_INVALID", "payment_mode_station_conflict", "A forma de pagamento não corresponde ao tipo de posto.");
    }
    if (effectivePaymentMode === "fleet_card" && !fleetCardId) throw fleetCardRequiredError();
    if (effectivePaymentMode !== "fleet_card" && fleetCardId) throw fleetCardModeError();
    const operatorId = internalPaymentMode
      ? actor.userId
      : parseOptionalUuid(body.operator_id ?? body.operatorId, "operatorId")?.toLowerCase();
    const requested: CreateFuelLogInput = {
      id: fuelLogId,
      tenantId: actor.tenantId,
      vehicleId,
      operatorId,
      workOrderId,
      fueledAt,
      fuelType: parseFuelType(body.fuel_type ?? body.fuelType, DEFAULT_FUEL_TYPE),
      liters,
      totalValue: parseTotalValue(body.total_value ?? body.totalValue),
      odometer,
      station: parseOptionalStation(body.station),
      stationType: resolved.stationType,
      paymentMode: effectivePaymentMode,
      paymentDueDate: effectivePaymentMode === "paid_now" ? deriveBusinessDate(fueledAt) : (body.payment_due_date ?? body.paymentDueDate ?? deriveBusinessDate(fueledAt)) as string,
      fleetCardId,
      supplierId: resolved.supplierId ?? undefined,
      stockItemId,
      ...key,
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (operatorId === undefined) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "fuel_operator_required",
        "Informe quem realizou o abastecimento.",
      );
    }
    if (
      !(await this.canSelectOperator(actor, operatorId)) ||
      !(await this.references.isActiveOperator?.(actor, operatorId))
    ) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "fuel_operator_invalid",
        "Informe um operador ativo da organização que você possa selecionar.",
      );
    }
    // Ω4C PR-08b (RN-BAIXA-01) — a baixa (saldo insuficiente → 409; item que não é combustível → 422) só existe no INTERNO.
    const exit: FuelLogStockExitInput | undefined =
      resolved.stationType === "internal" && stockItemId !== undefined
        ? { sourceId: fuelLogId, stockItemId, quantity: liters, vehicleId }
        : undefined;

    const now = new Date();
    const dueDate = (body.payment_due_date ?? body.paymentDueDate) as string | undefined;
    const { fuelLog, accountingPosting } = await (this.references.unit
      ? this.references.unit.run(actor, async (unit) => {
          const input = await withFleetCard(requested, dueDate, unit.lockFleetCard);
          // O pátio é o de base da viatura no dia do gasto, também quando o lançamento é retroativo.
          const isPayable = unit.finance && input.isActive && input.stationType === "external" &&
            input.paymentMode !== "expense_report" && input.totalValue > 0;
          const settleNow = unit.finance && input.isActive && input.paymentMode === "paid_now" &&
            input.totalValue > 0 && actor.permissions.includes("financial_entries:create");
          if (settleNow && !payment) throw fuelPaymentRequired();
          if (payment && !settleNow) {
            throw new FuelLogError(422, "FUEL_LOG_INVALID", "fuel_payment_unavailable", "A baixa exige abastecimento ativo e Financeiro habilitado.");
          }
          const yardId = isPayable ? await unit.readVehicleBaseYard?.(vehicleId, input.fueledAt) : undefined;
          if (unit.finance && (yardId || settleNow)) await assertFuelPaymentReach(unit.finance, actor, yardId);
          // A baixa PRIMEIRO: ela trava o item do estoque. Gravar o abastecimento antes deixaria dois lançamentos do mesmo
          // tanque, cada um com a trava leve da referência ao item, esperando um pelo outro (impasse).
          const precreated = unit.createBeforeStock ? await unit.fuelLogs.create(input) : undefined;
          if (exit) await unit.postExit(exit);

          const created = precreated ?? await unit.fuelLogs.create(input);
          const supplier = created.supplierId ? await unit.finance?.suppliers.findById(actor.tenantId, created.supplierId) : undefined;
          let accountingPosting: FuelLogWithEfficiency["accountingPosting"];
          if (unit.finance) {
            const outcome = await reconcileFleetCostInUnit(unit.finance, actor, {
              ...toFuelCost(created, supplier?.name, { yardId }),
              // P-4 (D-DONO-2212-RODADA-14 item 3): o gasto da frota lançado com o mês original fechado entra
              // no mês corrente aberto. Vale igualmente para a prazo e pago na hora (com ou sem alçada): a
              // gaveta aberta também guarda o gasto tardio, com a data real preservada e o aviso de lançamento.
              postLateAt: created.paymentMode === "on_account" || created.paymentMode === "paid_now" ? now : undefined,
            });
            if (outcome.kind === "created") accountingPosting = fuelAccountingPosting(created, outcome.title);
            if (payment) {
              if (outcome.kind !== "created") {
                throw new FuelLogError(422, "FUEL_LOG_INVALID", "fuel_payment_unavailable", "A baixa exige uma conta a pagar nova.");
              }
              await unit.validatePaymentAccount?.(payment.accountId, outcome.title.currency);
              // A baixa segue a emissão do título: no lançamento tardio o título foi postado no mês corrente,
              // e a baixa não pode cair no mês fechado da compra (o lançamento recusa período fechado).
              await settleFuelPayment(unit.finance, actor, outcome.title, payment, outcome.title.issueDate, unit.requireOpenDrawer);
            }
          }
          return { fuelLog: created, accountingPosting };
        })
      : withFleetCard(requested, dueDate, (id) => this.readFleetCard(actor, id)).then((input) => this.createWithCompensation(actor, input, exit)).then((fuelLog) => ({ fuelLog, accountingPosting: undefined })));

    return { ...await this.withEfficiency(actor, fuelLog), accountingPosting };
  }

  /** Sem unidade (modo em memória e o RDV, que não baixa estoque): baixa antes de gravar e estorna se a gravação falhar. */
  private async createWithCompensation(
    actor: FuelLogActorContext,
    input: CreateFuelLogInput,
    exit: FuelLogStockExitInput | undefined,
  ): Promise<FuelLog> {
    if (exit) await this.postStockExit(actor, exit);

    try {
      return await this.repository.create(input);
    } catch (error) {
      if (exit) await this.reverseStockExit(actor, exit.sourceId);
      throw error;
    }
  }

  async get(actor: FuelLogActorContext, fuelLogId: string): Promise<FuelLogWithEfficiency> {
    const fuelLog = await this.getEntity(actor, fuelLogId);

    return this.withEfficiency(actor, fuelLog);
  }

  /**
   * Tenant-scoped, read-only max odometer for a vehicle across fuel logs. Reused
   * by the maintenance module (F2 R1.2) so the odometer stays monotonic across
   * BOTH fuel_logs and maintenance_orders.
   */
  async listPayableReview(actor: FuelLogActorContext, query: RawRecord) {
    return this.runPayableReview(actor, async (unit, finance) => {
      const page = await unit.fuelLogs.list({
        ...readFuelLogFilters(actor, query), limit: parseLimit(query.limit), offset: parseOffset(query.offset),
      });
      const items = [];
      const needsDueDate = [];
      const needsSettlementReview = [];
      const inactiveWithPayable = [];
      for (const log of page.items) {
        if (!log.isActive) {
          if (await finance.titles.findActiveBySource(actor.tenantId, "fuel_log", log.id, "payable")) {
            inactiveWithPayable.push(fuelReviewSummary(log));
          }
          continue;
        }
        const paidNow = isFuelSettlementReviewCandidate(log);
        if (!paidNow && !isFuelPayableReviewCandidate(log)) continue;
        if (!(await isFleetPayableReviewPending(finance, actor.tenantId, "fuel_log", log.id))) continue;
        if (paidNow) {
          needsSettlementReview.push(fuelReviewSummary(log));
          continue;
        }
        const cost = await readFuelReviewCost(finance, log);
        if (cost) items.push(fleetPayableSnapshot(cost));
        else needsDueDate.push(fuelReviewSummary(log));
      }
      const nextOffset = page.offset + page.items.length;
      return { items, needsDueDate, needsSettlementReview, inactiveWithPayable, nextOffset: nextOffset < page.total ? nextOffset : null };
    });
  }

  async confirmPayableReview(actor: FuelLogActorContext, body: RawRecord) {
    const items = parseFleetPayableSelection(body.items, "fuel_log");
    return this.runPayableReview(actor, async (unit, finance) => {
      const periods = new Set<string>();
      for (const { id } of items) {
        const log = await this.getEntity(actor, id, unit.fuelLogs);
        if (isFuelPayableReviewCandidate(log) && log.paymentDueDate &&
            !(await finance.titles.findActiveBySource(actor.tenantId, "fuel_log", id, "payable"))) {
          periods.add(deriveCompetencia(log.fueledAt));
        }
      }
      // A competência precede a linha do abastecimento, como na edição e no lançamento unitário.
      for (const period of [...periods].sort()) await finance.assertPeriodOpenShared(period, periodClosedError);
      const locked = new Map<string, FuelLog>();
      for (const id of items.map((item) => item.id).sort()) {
        const log = await unit.fuelLogs.findByIdForUpdate(actor.tenantId, id);
        if (!log) throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "not_found", "Fuel log was not found.");
        locked.set(id, log);
      }
      const results = [];
      for (const reviewed of items) {
        const log = locked.get(reviewed.id);
        const cost = log && await readFuelReviewCost(finance, log);
        results.push(await confirmReviewedPayable(finance, actor, cost, reviewed));
      }
      return results;
    });
  }

  private runPayableReview<T>(
    actor: FuelLogActorContext,
    work: (unit: FuelLogUnit, finance: FinancialUowContext) => Promise<T>,
  ): Promise<T> {
    const unit = this.references.unit;
    if (!unit) throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
    return unit.run(actor, async (ctx) => {
      const scope = await ctx.finance?.lockActorYardScope(actor.userId);
      return work(ctx, requireFleetPayableReview(ctx.finance, scope));
    });
  }

  /** Lançamento da rota antiga: origem e conta sob as mesmas travas e com dados da origem. */
  async launchPayable(actor: FuelLogActorContext, fuelLogId: string, amount: number, dueDate: string, yardId?: string) {
    const observed = await this.getEntity(actor, fuelLogId);
    const { deriveCompetencia } = await import("../../config/business-time.js");
    const { periodClosedError, sourceAlreadyLaunchedError } = await import("../financial-titles/financial-title.repository.js");
    const { FinancialTitleError } = await import("../financial-titles/financial-title.types.js");
    const { roundMoney } = await import("../financial-titles/financial-title.validators.js");
    const work = async (unit: FuelLogUnit) => {
      if (!unit.finance) throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
      const scope = await unit.finance.lockActorYardScope(actor.userId);
      const period = deriveCompetencia(observed.fueledAt);
      await unit.finance.assertPeriodOpenShared(period, periodClosedError);
      const locked = await unit.fuelLogs.findByIdForUpdate(actor.tenantId, fuelLogId);
      if (!locked) throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "fuel_log_not_found", "Abastecimento não encontrado.");
      if (deriveCompetencia(locked.fueledAt) !== period) throw new FuelLogError(409, "FUEL_LOG_CONFLICT", "fuel_log_changed", "O abastecimento mudou; tente novamente.");
      if (await unit.finance.titles.findActiveBySource(actor.tenantId, "fuel_log", fuelLogId, "payable")) throw sourceAlreadyLaunchedError();
      if (isFuelSettlementReviewCandidate(locked) &&
          await isFleetPayableReviewPending(unit.finance, actor.tenantId, "fuel_log", locked.id)) {
        throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "fuel_log_settlement_review_required",
          "Confira a baixa do abastecimento pago na hora antes de lançar uma conta.");
      }
      if (roundMoney(locked.totalValue) !== roundMoney(amount)) throw new FinancialTitleError(422, "FINANCIAL_TITLE_INVALID", "payable_amount_mismatch", "O valor deve ser o do abastecimento.");
      if (!locked.isActive || locked.stationType === "internal" || locked.paymentMode === "internal" || locked.paymentMode === "expense_report" || locked.totalValue <= 0) {
        throw new FinancialTitleError(422, "FINANCIAL_TITLE_INVALID", "fuel_log_not_payable", "Este abastecimento não gera conta.");
      }
      // A base do dia decide o pátio; o pedido só vale quando ela é desconhecida.
      const baseYardId = await unit.readVehicleBaseYard?.(locked.vehicleId, locked.fueledAt);
      if (baseYardId && !canSeeFinancialRow(scope, baseYardId)) throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "not_found", "Fuel log was not found.");
      if (locked.fleetCardId && dueDate !== locked.paymentDueDate) throw fleetCardDueDateError();
      const saved = await unit.fuelLogs.update({ tenantId: actor.tenantId, fuelLogId, paymentDueDate: locked.paymentMode === "paid_now" ? deriveBusinessDate(locked.fueledAt) : dueDate, updatedBy: actor.userId });
      if (!saved) throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "fuel_log_not_found", "Abastecimento não encontrado.");
      const supplier = saved.supplierId ? await unit.finance.suppliers.findById(actor.tenantId, saved.supplierId) : undefined;
      await reconcileFleetCostInUnit(unit.finance, actor, toFuelCost(saved, supplier?.name, { launchLegacy: true, yardId: baseYardId ?? yardId }));
      const title = await unit.finance.titles.findActiveBySource(actor.tenantId, "fuel_log", fuelLogId, "payable");
      if (!title) throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "source_not_launched", "Conta não criada.");
      return title;
    };
    if (this.references.unit) return this.references.unit.run(actor, work);
    const { createDefaultFinancialUnitOfWork } = await import("../financial-uow/index.js");
    const financial = await createDefaultFinancialUnitOfWork();
    return financial.run(actor.tenantId, (ctx) => this.unitWithoutTransaction.run(actor, (unit) => work({ ...unit, finance: ctx })));
  }

  async getMaxOdometerForVehicle(actor: FuelLogActorContext, vehicleId: string): Promise<number | undefined> {
    return this.repository.maxOdometerForVehicle(actor.tenantId, vehicleId);
  }

  async update(actor: FuelLogActorContext, fuelLogId: string, body: RawRecord): Promise<FuelLogWithEfficiency> {
    const existing = await this.getEntity(actor, fuelLogId);

    // Ω4C PR-08b (RN-BAIXA-07) — com uma baixa ATIVA, os campos que a determinam (liters/stock_item_id/station_type)
    // ficam TRAVADOS (409 stock_baixa_locked). Desativar o abastecimento (is_active=false) DESTRAVA revertendo a
    // baixa (estorno compensatório). Editar só notes/odometer/etc. permanece livre.
    const isActive = readOptionalBoolean(body.is_active ?? body.isActive);
    const deactivating = existing.isActive && isActive === false;
    const editsStockField = bodyHasField(body, "liters", "stock_item_id", "stockItemId", "station_type", "stationType");
    const activeExit = await this.hasActiveStockExit(actor, existing.id);
    if (activeExit && editsStockField && !deactivating) {
      throw new FuelLogError(
        409,
        "FUEL_LOG_CONFLICT",
        "stock_baixa_locked",
        "Existe uma baixa de estoque ATIVA — desative o abastecimento (reverte a baixa) antes de editar litros/item/posto.",
      );
    }

    const { stationType, supplierId } = await this.resolveStationAndSupplierForUpdate(actor, existing, body);
    const odometer = parseOptionalOdometer(body.odometer);
    if (odometer !== undefined) {
      await this.assertOdometerMonotonic(actor, existing.vehicleId, odometer, false);
    }
    const due = body.payment_due_date ?? body.paymentDueDate;
    if (due !== undefined && (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(`${due}T00:00:00Z`)) || new Date(`${due}T00:00:00Z`).toISOString().slice(0, 10) !== due)) {
      throw new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_payment_due_date", "Vencimento inválido.");
    }
    const paymentMode = body.payment_mode ?? body.paymentMode;
    if (paymentMode !== undefined && !["on_account", "paid_now", "fleet_card", "internal"].includes(paymentMode as string)) {
      throw new FuelLogError(400, "FUEL_LOG_INVALID", "invalid_payment_mode", "Forma de pagamento inválida.");
    }
    if (existing.paymentMode === "expense_report" && paymentMode !== undefined) {
      throw new FuelLogError(409, "FUEL_LOG_CONFLICT", "fuel_payment_mode_reserved", "A forma de pagamento pertence ao relatório de despesas.");
    }
    const stationChanged = stationType !== undefined && stationType !== existing.stationType;
    const inferredMode = stationChanged && existing.paymentMode !== "expense_report" && existing.paymentMode !== "not_informed"
      ? (stationType === "internal" ? "internal" : "on_account") : undefined;
    const effectiveMode = (paymentMode ?? inferredMode ?? existing.paymentMode) as import("./fuel-log.types.js").FuelPaymentMode | undefined;
    const effectiveStation = stationType ?? existing.stationType;
    if ((paymentMode !== undefined || stationType !== undefined) && effectiveMode !== "expense_report" && effectiveMode !== "not_informed" &&
        ((effectiveStation === "external" && effectiveMode === "internal") || (effectiveStation === "internal" && effectiveMode !== "internal"))) {
      throw new FuelLogError(422, "FUEL_LOG_INVALID", "payment_mode_station_conflict", "A forma de pagamento não corresponde ao tipo de posto.");
    }
    const requestedCardId = parseOptionalUuid(body.fleet_card_id ?? body.fleetCardId, "fleetCardId")?.toLowerCase();
    if (requestedCardId && effectiveMode !== "fleet_card") throw fleetCardModeError();
    // Compra no cartão anterior ao cadastro segue editável sem escolher cartão; quem muda para cartão escolhe um.
    if (effectiveMode === "fleet_card" && existing.paymentMode !== "fleet_card" && !requestedCardId) throw fleetCardRequiredError();
    const rawFueledAt = body.fueled_at ?? body.fueledAt;
    const changedFueledAt = rawFueledAt === undefined ? undefined : parseFueledAt(rawFueledAt);
    const requested: UpdateFuelLogInput = {
      tenantId: actor.tenantId,
      fuelLogId: parseRequiredUuid(fuelLogId, "fuelLogId"),
      operatorId: parseOptionalUuid(body.operator_id ?? body.operatorId, "operatorId"),
      workOrderId: parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId"),
      fuelType: parseOptionalFuelType(body.fuel_type ?? body.fuelType),
      fueledAt: changedFueledAt,
      liters: parseOptionalLiters(body.liters),
      totalValue: parseOptionalTotalValue(body.total_value ?? body.totalValue),
      odometer,
      station: parseOptionalStation(body.station),
      stationType,
      supplierId,
      paymentMode: (paymentMode ?? inferredMode) as import("./fuel-log.types.js").FuelPaymentMode | undefined,
      paymentDueDate: effectiveMode === "paid_now" && (due !== undefined || paymentMode !== undefined || changedFueledAt !== undefined)
        ? deriveBusinessDate(changedFueledAt ?? existing.fueledAt) : due as string | undefined,
      notes: parseOptionalNotes(body.notes),
      isActive,
      updatedBy: actor.userId,
    };
    const unitOfWork = this.references.unit ?? this.unitWithoutTransaction;
    const updated = await unitOfWork.run(actor, async (unit) => {
      let input = requested;
      // O período precede a linha do gasto nas alterações que podem afetar a conta.
      const financialChange = input.fueledAt !== undefined || input.totalValue !== undefined || input.supplierId !== undefined || input.stationType !== undefined || input.paymentMode !== undefined || input.paymentDueDate !== undefined || input.isActive !== undefined || requestedCardId !== undefined;
      const scope = unit.finance && financialChange ? await unit.finance.lockActorYardScope(actor.userId) : undefined;
      const assertTitleAccess = (title: FinancialTitle, log: FuelLog): void => {
        if (canSeeFinancialRow(scope, title.yardId)) return;
        // A conta automática sem pátio acompanha a edição do gasto pelo autor comum aos dois registros.
        // Esta conferência só vale na origem; as rotas financeiras continuam usando o recorte próprio.
        if (!title.yardId && log.paymentMode && log.paymentMode !== "not_informed" &&
            title.createdBy === actor.userId && log.createdBy === actor.userId) return;
        throw titleNotFoundError();
      };
      const lockedPeriods = new Set<string>();
      let previousPosting: FinancialTitle | undefined;
      if (unit.finance && financialChange) {
        const activeTitle = await unit.finance.titles.findActiveBySource(actor.tenantId, "fuel_log", existing.id, "payable");
        const mode = input.paymentMode ?? existing.paymentMode;
        const couldCreate = (input.isActive ?? existing.isActive) && (input.stationType ?? existing.stationType) === "external" && mode !== "internal" && mode !== "expense_report" && mode !== "not_informed" && (input.totalValue ?? existing.totalValue) > 0;
        if (activeTitle || couldCreate) {
          const originalPeriod = deriveCompetencia(existing.fueledAt);
          if (activeTitle && activeTitle.competencia !== originalPeriod &&
              (input.fueledAt === undefined || input.fueledAt.getTime() === existing.fueledAt.getTime())) {
            previousPosting = activeTitle;
          }
          const periods = previousPosting ? [previousPosting.competencia]
            : [originalPeriod, deriveCompetencia(input.fueledAt ?? existing.fueledAt), ...(activeTitle ? [activeTitle.competencia] : [])];
          for (const period of [...new Set(periods)].sort()) {
            await unit.finance.assertPeriodOpenShared(period, periodClosedError);
            lockedPeriods.add(period);
          }
        }
        if (activeTitle) assertTitleAccess(activeTitle, existing);
      }
      // Trava a linha antes de decidir, sem gravar antes da conferência financeira.
      const locked = await unit.fuelLogs.findByIdForUpdate(actor.tenantId, existing.id);
      if (!locked) return undefined;
      input = await this.withFleetCardChange(input, locked, requestedCardId, due as string | undefined, unit.lockFleetCard);
      if (locked.paymentMode === "expense_report" && input.totalValue !== undefined && input.totalValue !== locked.totalValue) {
        throw new FuelLogError(409, "FUEL_LOG_CONFLICT", "fuel_payment_mode_reserved", "Corrija o valor no relatório de despesas.");
      }
      if (unit.finance && financialChange) {
        const activeTitle = await unit.finance.titles.findActiveBySource(actor.tenantId, "fuel_log", existing.id, "payable");
        if (activeTitle) assertTitleAccess(activeTitle, locked);
        // Trocar o cartão muda a compra de fatura, mesmo com igual vencimento e valor: conta já paga não troca.
        if (activeTitle && input.fleetCardId !== undefined && (input.fleetCardId ?? undefined) !== locked.fleetCardId) {
          const title = await unit.finance.titles.findByIdForUpdate(actor.tenantId, activeTitle.id);
          if (title) await assertFleetTitleUnsettled(unit.finance, actor.tenantId, title);
        }
        if (previousPosting && (activeTitle?.id !== previousPosting.id || activeTitle.competencia !== previousPosting.competencia ||
            locked.fueledAt.getTime() !== existing.fueledAt.getTime())) throw fuelLogChanged();
      }
      if (unit.finance && lockedPeriods.size > 0 && !previousPosting) {
        if (!lockedPeriods.has(deriveCompetencia(locked.fueledAt))) throw fuelLogChanged();
      }

      // O combustível devolvido não volta a sair pelo mesmo abastecimento: reativar deixaria um lançamento ativo com o
      // combustível ainda no tanque. O caminho é lançar um novo abastecimento.
      const reactivating = input.isActive === true;
      if (reactivating && (await unit.hasReversedExit(existing.id))) throw stockBaixaReversedError();

      const saved = await unit.fuelLogs.update(input);
      // Ω4C PR-08b (RN-BAIXA-05) — desativar devolve a baixa, no mesmo ato (idempotente; no-op se não houver baixa ativa).
      if (saved && locked.isActive && !saved.isActive) await unit.reverseExit(existing.id);
      if (saved && unit.finance && financialChange) {
        const supplier = saved.supplierId ? await unit.finance.suppliers.findById(actor.tenantId, saved.supplierId) : undefined;
        const cost = toFuelCost(saved, supplier?.name);
        // Uma conta antiga pode ter condições financeiras definidas antes da integração.
        // Campos reapresentados com o mesmo valor no abastecimento não mudam essas condições.
        const preserveExisting = (cost.legacy || locked.paymentMode === undefined || locked.paymentMode === "not_informed") ? {
          amount: saved.totalValue === locked.totalValue,
          dueDate: saved.paymentDueDate === locked.paymentDueDate,
          issueDate: saved.fueledAt.getTime() === locked.fueledAt.getTime(),
          party: saved.supplierId === locked.supplierId,
        } : undefined;
        await reconcileFleetCostInUnit(unit.finance, actor, {
          ...cost, legacy: true, preserveExisting,
          incurredAt: previousPosting?.issueDate ?? cost.incurredAt,
          recreateAfterReactivation: !locked.isActive && saved.isActive && !cost.legacy,
        }, (title) => assertTitleAccess(title, locked));
      }
      return saved;
    });

    if (!updated) {
      throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "not_found", "Fuel log was not found.");
    }

    return this.withEfficiency(actor, updated);
  }

  private async readFleetCard(actor: FuelLogActorContext, fleetCardId: string): Promise<FleetCard | undefined> {
    return this.references.readFleetCard?.(actor, fleetCardId);
  }

  /** O vínculo com o cartão na edição, decidido com a linha do abastecimento travada. */
  private async withFleetCardChange(
    input: UpdateFuelLogInput,
    locked: FuelLog,
    requestedCardId: string | undefined,
    due: string | undefined,
    lockFleetCard: FuelLogUnit["lockFleetCard"],
  ): Promise<UpdateFuelLogInput> {
    const mode = input.paymentMode ?? locked.paymentMode;
    if (mode !== "fleet_card") return locked.fleetCardId ? { ...input, fleetCardId: null } : input;
    const fleetCardId = requestedCardId ?? locked.fleetCardId;
    if (!fleetCardId) {
      if (locked.paymentMode !== "fleet_card") throw fleetCardRequiredError();
      return input;
    }
    const fueledAt = input.fueledAt ?? locked.fueledAt;
    const sameCard = fleetCardId === locked.fleetCardId;
    // Sem trocar cartão nem dia, o vencimento gravado fica: mudar a regra do cartão não reescreve compra antiga.
    if (sameCard && deriveBusinessDate(fueledAt) === deriveBusinessDate(locked.fueledAt)) {
      if (due !== undefined && due !== locked.paymentDueDate) throw fleetCardDueDateError();
      return { ...input, paymentDueDate: undefined };
    }
    const card = await lockFleetCard?.(fleetCardId);
    if (!card || (!card.isActive && !sameCard)) throw fleetCardUnavailableError();
    const paymentDueDate = fleetCardDueDate(fueledAt, card);
    if (due !== undefined && due !== paymentDueDate) throw fleetCardDueDateError();
    return { ...input, fleetCardId, paymentDueDate };
  }

  /** Modo em memória: os mesmos passos, sobre os resolvedores de estoque injetados (sem transação para desfazer). */
  private readonly unitWithoutTransaction: FuelLogUnitOfWork = {
    run: (actor, work) =>
      work({
        fuelLogs: this.repository,
        readVehicleBaseYard: (id, day) => this.references.readVehicleBaseYard?.(actor, id, day) ?? Promise.resolve(undefined),
        lockFleetCard: (id) => this.readFleetCard(actor, id),
        postExit: (input) => this.postStockExit(actor, input),
        reverseExit: (fuelLogId) => this.reverseStockExit(actor, fuelLogId),
        // Abastecimento com item de estoque sempre nasceu com baixa: sem baixa ATIVA, ela já foi devolvida.
        hasReversedExit: async (fuelLogId) => {
          if (!this.references.hasActiveStockExit) return false;
          const fuelLog = await this.repository.findById(actor.tenantId, fuelLogId);

          return fuelLog?.stockItemId !== undefined && !(await this.hasActiveStockExit(actor, fuelLogId));
        },
      }),
  };

  private async postStockExit(actor: FuelLogActorContext, input: FuelLogStockExitInput): Promise<void> {
    const resolver = this.references.postStockExit;
    if (resolver) {
      await resolver(actor, input);
    }
  }

  private async reverseStockExit(actor: FuelLogActorContext, fuelLogId: string): Promise<void> {
    const resolver = this.references.reverseStockExit;
    if (resolver) {
      await resolver(actor, fuelLogId);
    }
  }

  private async hasActiveStockExit(actor: FuelLogActorContext, fuelLogId: string): Promise<boolean> {
    const resolver = this.references.hasActiveStockExit;

    return resolver ? resolver(actor, fuelLogId) : false;
  }

  private async getEntity(actor: FuelLogActorContext, fuelLogId: string, repo = this.repository): Promise<FuelLog> {
    const fuelLog = await repo.findById(actor.tenantId, parseRequiredUuid(fuelLogId, "fuelLogId"), actor.userId);

    if (!fuelLog) {
      throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "not_found", "Fuel log was not found.");
    }

    return fuelLog;
  }

  private async canSelectOperator(actor: FuelLogActorContext, operatorId: string): Promise<boolean> {
    if (isSamePerson(actor.userId, operatorId)) return true;
    if (!actor.permissions.includes("users.read")) return false;
    const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [operatorId] });
    return canReadUserTarget(reach.actorScope, reach.scopeOf(operatorId), false);
  }

  private async assertVehicleReference(actor: FuelLogActorContext, vehicleId: string, workOrderId?: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId, workOrderId) : false;

    if (!exists) {
      throw new FuelLogError(
        400,
        "FUEL_LOG_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }

  // RN-ABA-02 — resolve o fornecedor no tenant do ator (server-side). Cross-tenant / inexistente → 400.
  // Reusa o resolver do módulo suppliers (sem gate de permissão próprio, igual ao resolver de veículo).
  private async resolveSupplierReference(actor: FuelLogActorContext, supplierId: string): Promise<ResolvedSupplier> {
    const resolver = this.references.resolveSupplier;
    const supplier = resolver ? await resolver(actor, supplierId) : null;

    if (!supplier) {
      throw new FuelLogError(
        400,
        "FUEL_LOG_INVALID",
        "invalid_supplier_reference",
        "supplierId does not reference a supplier in this organization.",
      );
    }

    return supplier;
  }

  // RN-ABA-01/02 — reconcilia posto x fornecedor na CRIAÇÃO. EXTERNO explícito exige supplier (422);
  // INTERNO proíbe supplier (422). Sem `station_type` no corpo → default external SEM exigir supplier
  // (compat: logs legados / `station` texto-livre coexistem — D-Ω4C-FUEL-STATION-TYPE).
  private async resolveStationAndSupplier(
    actor: FuelLogActorContext,
    input: { readonly stationType: StationType; readonly stationTypeExplicit: boolean; readonly supplierId?: string },
  ): Promise<{ readonly stationType: StationType; readonly supplierId?: string }> {
    if (input.stationType === "internal") {
      if (input.supplierId !== undefined) {
        throw new FuelLogError(
          422,
          "FUEL_LOG_INVALID",
          "supplier_not_allowed_for_internal",
          "Abastecimento INTERNO não aceita fornecedor.",
        );
      }
      return { stationType: "internal", supplierId: undefined };
    }

    if (input.supplierId !== undefined) {
      await this.resolveSupplierReference(actor, input.supplierId);
      return { stationType: "external", supplierId: input.supplierId };
    }

    if (input.stationTypeExplicit) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "supplier_required_for_external",
        "Abastecimento EXTERNO exige um fornecedor.",
      );
    }

    // Compat: station_type omitido → external de retrocompat, sem fornecedor obrigatório.
    return { stationType: "external", supplierId: undefined };
  }

  // RN-ABA-01/02 — mesma reconciliação para a EDIÇÃO (parcial). `supplierId` no retorno: `undefined`
  // mantém o valor atual; `null` limpa (transição EXTERNO -> INTERNO); string define/valida um novo.
  private async resolveStationAndSupplierForUpdate(
    actor: FuelLogActorContext,
    existing: FuelLog,
    body: RawRecord,
  ): Promise<{ readonly stationType?: StationType; readonly supplierId?: string | null }> {
    const stationType = parseOptionalStationType(body.station_type ?? body.stationType);
    const supplierId = parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId");
    const effectiveStationType = stationType ?? existing.stationType;

    if (effectiveStationType === "internal") {
      if (supplierId !== undefined) {
        throw new FuelLogError(
          422,
          "FUEL_LOG_INVALID",
          "supplier_not_allowed_for_internal",
          "Abastecimento INTERNO não aceita fornecedor.",
        );
      }
      // Transição EXTERNO -> INTERNO: limpa o fornecedor herdado. Já-interno: mantém (undefined).
      const clearSupplier = stationType === "internal" && existing.stationType !== "internal";
      return { stationType, supplierId: clearSupplier ? null : undefined };
    }

    if (supplierId !== undefined) {
      await this.resolveSupplierReference(actor, supplierId);
      return { stationType, supplierId };
    }

    // EXTERNO explícito sem fornecedor no corpo só é válido se o log já tiver um fornecedor.
    if (stationType === "external" && !existing.supplierId) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "supplier_required_for_external",
        "Abastecimento EXTERNO exige um fornecedor.",
      );
    }

    return { stationType, supplierId: undefined };
  }

  // R1.2 — odometer is monotonic non-decreasing per vehicle. On create the new
  // reading must be >= the highest already recorded for the vehicle (F1 scope:
  // checked against fuel_logs only).
  private async assertOdometerMonotonic(
    actor: FuelLogActorContext,
    vehicleId: string,
    odometer: number,
    checkManualHistory = true,
  ): Promise<void> {
    const [maxOdometer, maxTraccarOdometer] = await Promise.all([
      checkManualHistory ? this.repository.maxOdometerForVehicle(actor.tenantId, vehicleId) : Promise.resolve(undefined),
      this.references.maxTraccarOdometer?.(actor, vehicleId) ?? Promise.resolve(undefined),
    ]);

    if (maxTraccarOdometer !== undefined && odometer < maxTraccarOdometer) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "odometer_regressive",
        `Odômetro (${odometer}) deve ser ≥ à maior amostra válida do Traccar (${maxTraccarOdometer}).`,
      );
    }

    if (maxOdometer !== undefined && odometer < maxOdometer) {
      throw new FuelLogError(
        422,
        "FUEL_LOG_INVALID",
        "odometer_regressive",
        `Odômetro (${odometer}) deve ser ≥ ao último registrado (${maxOdometer}) para a viatura.`,
      );
    }
  }

  private async withEfficiency(actor: FuelLogActorContext, fuelLog: FuelLog): Promise<FuelLogWithEfficiency> {
    const history = await this.repository.listByVehicleAscending(actor.tenantId, fuelLog.vehicleId);
    const supplierNames = await this.resolveSupplierNames(actor, [fuelLog]);

    return {
      fuelLog,
      ...computeEfficiency(fuelLog, history),
      supplierName: fuelLog.supplierId ? supplierNames.get(fuelLog.supplierId) : undefined,
    };
  }

  // Computes km/L per page item from each vehicle's full ordered history, fetched
  // once per distinct vehicle so a page mixing several viaturas stays cheap.
  private async attachEfficiencyToPage(
    actor: FuelLogActorContext,
    items: readonly FuelLog[],
  ): Promise<FuelLogWithEfficiency[]> {
    const vehicleIds = [...new Set(items.map((item) => item.vehicleId))];
    const histories = new Map<string, FuelLog[]>();

    await Promise.all(
      vehicleIds.map(async (vehicleId) => {
        histories.set(vehicleId, await this.repository.listByVehicleAscending(actor.tenantId, vehicleId));
      }),
    );

    const supplierNames = await this.resolveSupplierNames(actor, items);

    return items.map((fuelLog) => ({
      fuelLog,
      ...computeEfficiency(fuelLog, histories.get(fuelLog.vehicleId) ?? []),
      supplierName: fuelLog.supplierId ? supplierNames.get(fuelLog.supplierId) : undefined,
    }));
  }

  // §2.8 — nome do fornecedor como LABEL derivado; resolvido 1× por supplier distinto (evita N+1) e só
  // quando há supplier_id na página (custo zero no caso legado/interno sem fornecedor).
  private async resolveSupplierNames(
    actor: FuelLogActorContext,
    items: readonly FuelLog[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const resolver = this.references.resolveSupplier;
    if (!resolver) return names;

    const supplierIds = [...new Set(items.map((item) => item.supplierId).filter((id): id is string => Boolean(id)))];

    await Promise.all(
      supplierIds.map(async (supplierId) => {
        const supplier = await resolver(actor, supplierId);
        if (supplier) names.set(supplierId, supplier.name);
      }),
    );

    return names;
  }
}

/** A compra no cartão guarda o cartão e o vencimento da fatura em que caiu, calculado aqui e nunca digitado. */
async function withFleetCard(
  input: CreateFuelLogInput,
  due: string | undefined,
  lockFleetCard: FuelLogUnit["lockFleetCard"],
): Promise<CreateFuelLogInput> {
  if (!input.fleetCardId) return input;
  const card = await lockFleetCard?.(input.fleetCardId);
  if (!card?.isActive) throw fleetCardUnavailableError();
  const paymentDueDate = fleetCardDueDate(input.fueledAt, card);
  if (due !== undefined && due !== paymentDueDate) throw fleetCardDueDateError();
  return { ...input, paymentDueDate };
}

function fleetCardRequiredError(): FuelLogError {
  return new FuelLogError(422, "FUEL_LOG_INVALID", "fleet_card_required", "Escolha o cartão da frota.", "fleetCardId");
}

function fleetCardModeError(): FuelLogError {
  return new FuelLogError(422, "FUEL_LOG_INVALID", "fleet_card_mode_conflict", "O cartão da frota só vale na forma de pagamento com cartão.", "fleetCardId");
}

/** Cartão inexistente, de outra organização ou desativado: a mesma resposta. */
function fleetCardUnavailableError(): FuelLogError {
  return new FuelLogError(422, "FUEL_LOG_INVALID", "fleet_card_unavailable", "Escolha um cartão da frota ativo.", "fleetCardId");
}

function fleetCardDueDateError(): FuelLogError {
  return new FuelLogError(422, "FUEL_LOG_INVALID", "fleet_card_due_date_mismatch", "O vencimento é o da fatura do cartão. Atualize e confira.", "paymentDueDate");
}

function fuelLogChanged(): FuelLogError {
  return new FuelLogError(409, "FUEL_LOG_CONFLICT", "fuel_log_changed", "O abastecimento mudou; tente novamente.");
}

function fuelAccountingPosting(log: FuelLog, title: FinancialTitle | undefined): FuelLogWithEfficiency["accountingPosting"] {
  const incurredPeriod = deriveCompetencia(log.fueledAt);
  if (title && title.competencia !== incurredPeriod) return { incurredPeriod, postedPeriod: title.competencia };
  return undefined;
}

type ClientActionKey = { readonly clientActionId: string; readonly clientActionFingerprint: string };

function clientActionConflictError(): FuelLogError {
  return new FuelLogError(409, "FUEL_LOG_CONFLICT", "client_action_conflict", "Este abastecimento já foi gravado. Confira na lista.");
}

/** A chave do pedido e a impressão digital dele, com os mesmos leitores e padrões da gravação. Sem chave → `undefined`. */
function readClientActionKey(actor: FuelLogActorContext, body: RawRecord, payment: ReturnType<typeof readFuelPayment>): ClientActionKey | undefined {
  const clientActionId = parseOptionalUuid(body.client_action_id ?? body.clientActionId, "client_action_id");
  if (clientActionId === undefined) return undefined;
  const dueDate = body.payment_due_date ?? body.paymentDueDate;
  const rawFueledAt = body.fueled_at ?? body.fueledAt;
  const fingerprintFueledAt = rawFueledAt === undefined || rawFueledAt === null || rawFueledAt === "" ? undefined : parseFueledAt(rawFueledAt);
  const defaultDueDate = fingerprintFueledAt ? deriveBusinessDate(fingerprintFueledAt) : undefined;
  const paymentMode = body.payment_mode ?? body.paymentMode;
  const defaultPaymentMode = parseStationType(body.station_type ?? body.stationType, DEFAULT_STATION_TYPE) === "internal" ? "internal" : "on_account";

  return {
    clientActionId: clientActionId.toLowerCase(),
    clientActionFingerprint: buildFuelLogFingerprint({
      userId: actor.userId,
      vehicleId: parseRequiredUuid(body.vehicle_id ?? body.vehicleId, "vehicleId"),
      operatorId: parseOptionalUuid(body.operator_id ?? body.operatorId, "operatorId"),
      workOrderId: parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId"),
      fueledAt: fingerprintFueledAt,
      fuelType: parseFuelType(body.fuel_type ?? body.fuelType, DEFAULT_FUEL_TYPE),
      liters: parseLiters(body.liters),
      totalValue: parseTotalValue(body.total_value ?? body.totalValue),
      odometer: parseOdometer(body.odometer),
      ignorePreviousOdometer: readOptionalBoolean(body.ignore_previous_odometer ?? body.ignorePreviousOdometer) ?? false,
      station: parseOptionalStation(body.station),
      stationType: parseStationType(body.station_type ?? body.stationType, DEFAULT_STATION_TYPE),
      supplierId: parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId"),
      stockItemId: parseOptionalUuid(body.stock_item_id ?? body.stockItemId, "stockItemId"),
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      paymentMode: paymentMode === defaultPaymentMode ? undefined : paymentMode as string | undefined,
      paymentDueDate: dueDate === defaultDueDate ? undefined : dueDate as string | undefined,
      fleetCardId: parseOptionalUuid(body.fleet_card_id ?? body.fleetCardId, "fleetCardId"),
      paymentAccountId: payment?.accountId,
      settlementMethod: payment?.paymentMethod,
    }),
  };
}

/** True quando ao menos uma das chaves (snake/camel) está presente e não-vazia no corpo. */
function hasBodyValue(body: RawRecord, snakeKey: string, camelKey: string): boolean {
  for (const key of [snakeKey, camelKey]) {
    const value = body[key];
    if (value !== undefined && value !== null && value !== "") return true;
  }

  return false;
}

/**
 * Ω4C PR-08b — a chave está PRESENTE no corpo (mesmo `null`, p.ex. limpar stock_item_id). Distinto de hasBodyValue:
 * a trava da baixa dispara em QUALQUER tentativa de mexer no campo (setar OU limpar), não só em valor não-vazio.
 */
function bodyHasField(body: RawRecord, ...keys: string[]): boolean {
  return keys.some((key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined);
}

const memoryRepository = new InMemoryFuelLogRepository({
  // Ω4C busca lateral — em memória, os nomes da lista (placa/modelo, fornecedor) vêm dos singletons dos módulos.
  vehicleName: async (tenantId, vehicleId) => {
    const { getMemoryVehicleRepositoryForTests } = await import("../vehicles/vehicle.service.js");
    const vehicle = await getMemoryVehicleRepositoryForTests().findById(tenantId, vehicleId);
    return vehicle ? `${vehicle.plate} ${vehicle.model}`.trim() : undefined;
  },
  supplierName: async (tenantId, supplierId) => {
    const { getMemorySupplierRepositoryForTests } = await import("../suppliers/supplier.service.js");
    const supplier = await getMemorySupplierRepositoryForTests().findById(tenantId, supplierId);
    return supplier?.name;
  },
});
registerMemoryFuelOwnerReader(async (tenantId, sourceId) => {
  const fuel = await memoryRepository.findById(tenantId, sourceId);
  return !!fuel && fuel.isActive && fuel.paymentMode !== undefined && fuel.paymentMode !== "not_informed";
});
let defaultServicePromise: Promise<FuelLogService> | undefined;

export function createMemoryFuelLogService(
  core?: ICoreSaasService,
  reachUsers?: typeof resolveUsersReach,
): FuelLogService {
  let service: FuelLogService;
  const unit: FuelLogUnitOfWork = { run: async (actor, work) => {
    const { normalizeModuleKeys } = await import("../platform/platform-modules.service.js");
    const tenant = await (core ?? await createCoreSaasService()).getTenantForActor(actor.tenantId, actor.tenantId);
    return service.runMemoryUnit(actor, work, normalizeModuleKeys(tenant.modules).includes("finance"));
  } };
  service = new FuelLogService(memoryRepository, { ...createDefaultReferenceResolvers(core), unit }, reachUsers);
  return service;
}

export function getMemoryFuelLogRepositoryForTests(): InMemoryFuelLogRepository {
  return memoryRepository;
}

export async function createDefaultFuelLogService(core?: ICoreSaasService): Promise<FuelLogService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFuelLogService(core);
  }

  defaultServicePromise ??= createPrismaFuelLogService(core);

  return defaultServicePromise;
}

export function resetFuelLogRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFuelLogService(core?: ICoreSaasService): Promise<FuelLogService> {
  const { createPrismaFuelLogRepository } = await import("./fuel-log-prisma.repository.js");
  const { createPrismaFuelLogUnitOfWork } = await import("./fuel-log-unit.js");
  const repository = await createPrismaFuelLogRepository();

  return new FuelLogService(repository, {
    ...createDefaultReferenceResolvers(core),
    unit: await createPrismaFuelLogUnitOfWork(),
  });
}

/**
 * Builds the tenant-scoped vehicle resolver over the vehicles module's default
 * service. In memory mode this shares the same singleton the vehicle routes use,
 * so a vehicle created via POST /vehicles is visible here.
 */
function createDefaultReferenceResolvers(core?: ICoreSaasService): FuelLogReferenceResolvers {
  return {
    isActiveOperator: async (actor, id) => {
      try {
        const user = await (core ?? await createCoreSaasService()).getUserForTenant(id, actor.tenantId);
        return user.status === "active";
      } catch (error) {
        if (error instanceof CoreSaasError && error.reason === "user_not_found") return false;
        throw error;
      }
    },
    // A viatura tem de estar no alcance de quem registra. Exceção, a mesma da avaria: viatura emprestada. Quem lê a OS em que ela
    // rodou registra o abastecimento dessa OS.
    resolveVehicle: async (actor, id, workOrderId) => {
      try {
        await (await createDefaultVehicleService()).getVisible(actor, id);

        return true;
      } catch {
        if (!workOrderId) return false;
      }
      try {
        const { createDefaultWorkOrderService } = await import("../work-orders/work-order.service.js");
        return (await (await createDefaultWorkOrderService()).getForRead(actor, workOrderId)).vehicleId === id;
      } catch {
        return false;
      }
    },
    readVehicleBaseYard: async (actor, id, day) => {
      const { getMemoryVehicleRepositoryForTests } = await import("../vehicles/vehicle.service.js");
      return getMemoryVehicleRepositoryForTests().baseYardOn(actor.tenantId, id, day);
    },
    readFleetCard: async (actor, id) => {
      const { getMemoryFleetCardRepositoryForTests } = await import("../fleet-cards/fleet-card.repository.js");
      return getMemoryFleetCardRepositoryForTests().findById(actor.tenantId, id);
    },
    // Ω4C PR-05 — resolve o fornecedor via SupplierService.get (tenant-scoped, sem gate próprio, igual
    // ao resolver de veículo). Em memória compartilha o singleton do módulo suppliers.
    resolveSupplier: async (actor, id) => {
      try {
        const service = await createDefaultSupplierService();
        const supplier = await service.get(actor, id);

        return { id: supplier.id, name: supplier.name };
      } catch {
        return null;
      }
    },
    maxTraccarOdometer: async (actor, vehicleId) => {
      try {
        const { createCoreSaasService } = await import("../core-saas/core-saas-runtime.js");
        const { normalizeModuleKeys } = await import("../platform/platform-modules.service.js");
        const { listVehicleTraccarOdometerSamplesPrisma, traccarSampleKm } = await import(
          "../maintenance-orders/maintenance-order.fleet-odometer.js"
        );
        const { withTenantRls } = await import("../../database/rls.js");
        const { prisma } = await import("../../database/prisma.js");
        const core = await createCoreSaasService();
        const tenant = await core.getTenantForActor(actor.tenantId, actor.tenantId);
        const modules = normalizeModuleKeys(tenant.modules);
        if (!modules.includes("vehicles") || !modules.includes("telemetry")) return undefined;

        const samples = await withTenantRls(prisma, actor.tenantId, (tx) =>
          listVehicleTraccarOdometerSamplesPrisma(tx, actor.tenantId, vehicleId),
        );
        const values = samples.map(traccarSampleKm).filter((value) => value > 0);
        return values.length > 0 ? Math.max(...values) : undefined;
      } catch {
        return undefined;
      }
    },
    // Ω4C PR-08b — baixa de estoque do abastecimento INTERNO via InventoryService.createExitForSource
    // (service→service, sem `stock_movements:create` do usuário — como scheduleNextDueNotification do PR-06). O
    // sourceType é FIXADO em `fuel_log` aqui (o consumidor não escolhe) e o erro do seam (409/422) PROPAGA — NÃO
    // é engolido como os resolvers de existência (a rejeição precisa abortar o create). `import()` DINÂMICO:
    // direção consumidor→inventory sem aresta estática (inventory→work-orders→maintenance→fuel já é ciclo lazy).
    postStockExit: async (actor, input) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();
      await service.createExitForSource(actor, {
        sourceType: "fuel_log",
        sourceId: input.sourceId,
        itemId: input.stockItemId,
        quantity: input.quantity,
        vehicleId: input.vehicleId,
      });
    },
    reverseStockExit: async (actor, fuelLogId) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();
      await service.removeExitForSource(actor, "fuel_log", fuelLogId);
    },
    hasActiveStockExit: async (actor, fuelLogId) => {
      const { createDefaultInventoryService } = await import("../inventory/inventory.service.js");
      const service = await createDefaultInventoryService();

      return (await service.findExitBySource(actor, "fuel_log", fuelLogId)) !== undefined;
    },
  };
}
