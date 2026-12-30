import { materialCorrectionError, type MaterialQuantityCorrectionInput, type MaterialQuantityCorrectionResult } from "./material-quantity-correction.js";
import { env } from "../../config/env.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { createDefaultOperatorProfileService } from "../operator-profiles/operator-profile.service.js";
import { OperatorProfileError } from "../operator-profiles/operator-profile.types.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { createDefaultWorkOrderService } from "../work-orders/work-order.service.js";
import { classifyAbc, summarizeAbc, type AbcSummary } from "./inventory.abc.js";
import { BASE_CUSTODY_LABEL, resolveActorStockCustody } from "./inventory.actor-custody.js";
import { deriveReorder, roundToDecimalPrecision, signQuantity } from "./inventory.calculations.js";
import { InMemoryInventoryRepository, type InventoryRepository } from "./inventory.repository.js";
import {
  accessScopeUnavailable,
  costFieldsForbidden,
  custodyLookupUnavailableError,
  invalidCustodyError,
  invalidCustodyReferenceError,
  invalidStockItemReferenceError,
  itemNotFuelError,
  InventoryError,
  movementAlreadyReversedError,
  organizationScopeRequired,
  STOCK_EXIT_REASON_BY_SOURCE,
  type AbcClassAssignment,
  type ActorOperatorProfile,
  type CreateExitForSourceInput,
  type CreateMovementOutcome,
  type CustodyReferenceInfo,
  type CustodySummary,
  type InventoryActorContext,
  type InventoryItem,
  type InventoryItemView,
  type ListConsumptionRankingResult,
  type ListInventoryItemsInput,
  type ListInventoryItemsResult,
  type ListStockMovementsInput,
  type ListStockMovementsResult,
  type ResolveCostsVisible,
  type StockCustody,
  type StockExitSourceType,
  type StockMovement,
  type TechnicianStock,
  type TechnicianStockItem,
  type UpdateInventoryItemInput,
} from "./inventory.types.js";

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

/** R7.4 — the ABC window: consumption value is summed over the last 12 months. */
const ABC_WINDOW_DAYS = 365;

export type AbcRecalculateResult = {
  readonly summary: AbcSummary;
  readonly recalculatedAt: Date;
};
import {
  parseLimit,
  parseMovementType,
  parseName,
  parseNonNegativeNumber,
  parseOffset,
  parseOptionalCustodyType,
  parseOptionalDate,
  parseOptionalDescription,
  parseOptionalExitReason,
  parseOptionalItemType,
  parseOptionalLeadTimeDays,
  parseOptionalMovementType,
  parseOptionalName,
  parseOptionalPrice,
  parseOptionalReason,
  parseOptionalSearch,
  parseOptionalSku,
  parseOptionalUnit,
  parseOptionalUnitCost,
  parseOptionalUuid,
  parseQuantidade,
  parseRequiredUuid,
  parseSku,
  parseUnit,
  readOptionalBoolean,
} from "./inventory.validators.js";

type RawRecord = Record<string, unknown>;

/**
 * Tenant-scoped reads used to enforce cross-entity rules (mirror damages): a
 * cross-tenant / missing id resolves to "not found" and is rejected as an
 * invalid reference (400). There is no hard FK for either column.
 * - `resolveWorkOrder` validates `work_order_id` (REQUIRED for consumo, R7.2).
 * - `resolveVehicle` validates the OPTIONAL `vehicle_id`.
 */
export type InventoryReferenceResolvers = {
  readonly resolveWorkOrder?: (actor: InventoryActorContext, id: string) => Promise<boolean>;
  readonly resolveVehicle?: (actor: InventoryActorContext, id: string) => Promise<boolean>;
  /**
   * Ω4C PR-08 — resolve the CUSTODY operator-profile / vehicle in-tenant. `undefined` = cross-tenant/missing
   * (→ 400 invalid_custody_reference); otherwise the LABEL (professional name / vehicle plate — NEVER CNH),
   * reused by the custody-summary. The composite FK RESTRICT is the DB backstop (23503).
   */
  readonly resolveCustodyOperatorProfile?: (actor: InventoryActorContext, id: string) => Promise<CustodyReferenceInfo | undefined>;
  readonly resolveCustodyVehicle?: (actor: InventoryActorContext, id: string) => Promise<CustodyReferenceInfo | undefined>;
  /**
   * B-SAN3-15a (P1b) — o cadastro de profissional do PRÓPRIO ator (organização e usuário do token). `undefined` só
   * quando não há cadastro (ou o id do usuário não é UUID: vazio honesto); qualquer outra falha PROPAGA — uma falha de
   * banco nunca vira "sem cadastro". Sem resolvedor, o ator não tem cadastro.
   */
  readonly resolveActorOperatorProfile?: (actor: InventoryActorContext) => Promise<ActorOperatorProfile | undefined>;
  /**
   * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 4) — resolvedor do "enxerga custo/preço do estoque"
   * (= alcance de organização inteira). AUSENTE = `true`: é o serviço INTERNO (baixa do abastecimento, suítes que
   * montam o serviço à mão), que não responde a uma pessoa. As rotas usam `createDefaultInventoryService`, que
   * liga sempre o leitor canônico.
   */
  readonly resolveCostsVisible?: ResolveCostsVisible;
};

export class InventoryService {
  constructor(
    private readonly repository: InventoryRepository,
    private readonly references: InventoryReferenceResolvers = {},
  ) {}

  /**
   * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 4) — o serviço devolve `costsVisible`: quem vê a
   * organização inteira enxerga custo/preço na resposta; o restrito por pátio/filial recebe `null`.
   * Quem grava lê ANTES de gravar: se a leitura do alcance falhar, nada foi gravado e repetir é seguro.
   */
  async resolveCostsVisible(actor: InventoryActorContext): Promise<boolean> {
    const resolver = this.references.resolveCostsVisible;

    return resolver ? resolver(actor) : true;
  }

  async listItems(actor: InventoryActorContext, query: RawRecord): Promise<ListInventoryItemsResult> {
    const input: ListInventoryItemsInput = {
      tenantId: actor.tenantId,
      search: parseOptionalSearch(query.search),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      belowMin: readOptionalBoolean(query.below_min ?? query.belowMin, "belowMin"),
      // R7.5 — derived reorder filter: true → only items whose saldo <= reorder point.
      needsReorder: readOptionalBoolean(query.needs_reorder ?? query.needsReorder, "needsReorder"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.listItems(input);
  }

  async createItem(actor: InventoryActorContext, body: RawRecord): Promise<InventoryItemView> {
    await this.assertCostFieldsAllowed(actor, body);

    // `abc_class` and `avg_cost` are NEVER writable through the API: the class
    // comes from the F7b job and the average from the entrada flow (R7.3).
    const item = await this.repository.createItem({
      tenantId: actor.tenantId,
      sku: parseSku(body.sku),
      name: parseName(body.name),
      unit: parseUnit(body.unit),
      minQuantity: parseNonNegativeNumber(body.min_quantity ?? body.minQuantity, "minQuantity") ?? 0,
      maxQuantity: parseNonNegativeNumber(body.max_quantity ?? body.maxQuantity, "maxQuantity"),
      leadTimeDays: parseOptionalLeadTimeDays(body.lead_time_days ?? body.leadTimeDays),
      safetyStock: parseNonNegativeNumber(body.safety_stock ?? body.safetyStock, "safetyStock"),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      // Ω4C PR-08 — AutEM item fields (aditivos). "Cadastrar não cria saldo" continua invariante (saldo só via ENTRY).
      isFuel: readOptionalBoolean(body.is_fuel ?? body.isFuel, "isFuel") ?? false,
      itemType: parseOptionalItemType(body.item_type ?? body.itemType) ?? "product",
      purchasePrice: parseOptionalPrice(body.purchase_price ?? body.purchasePrice, "purchasePrice"),
      salePrice: parseOptionalPrice(body.sale_price ?? body.salePrice, "salePrice"),
      description: parseOptionalDescription(body.description),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });

    // A fresh item has no ledger yet — saldo and usage are 0 by definition (R7.5).
    const { reorderPoint, needsReorder } = deriveReorder({
      saldo: 0,
      usageAbs: 0,
      leadTimeDays: item.leadTimeDays,
      safetyStock: item.safetyStock,
    });

    return { ...item, saldo: 0, reorderPoint, needsReorder };
  }

  /**
   * R7.4 — recompute the ABC class of every ACTIVE item from its consumption value
   * over the last 12 months (Σ |qty| × cost of consumo/saida movements). The pure
   * `classifyAbc` does the Pareto cut (A ~80%, B ~95%, C rest); the repository then
   * writes the classes atomically. Returns a summary for the caller.
   */
  async recalculateAbc(actor: InventoryActorContext, now: Date = new Date()): Promise<AbcRecalculateResult> {
    const since = new Date(now.getTime() - ABC_WINDOW_DAYS * MILLIS_PER_DAY);
    const consumption = await this.repository.getConsumptionValues(actor.tenantId, since);
    const classes = classifyAbc(consumption);

    const assignments: AbcClassAssignment[] = [...classes.entries()].map(([id, abcClass]) => ({ id, abcClass }));
    await this.repository.applyAbcClasses(actor.tenantId, assignments, actor.userId);

    return { summary: summarizeAbc(classes), recalculatedAt: now };
  }

  /**
   * B-LEG-M13-08 (08b) — consumption ranking over the SAME 12-month ABC window. The repository
   * aggregates/orders/caps (value DESC, sku ASC, id ASC); the ABC class here is the LIVE Pareto
   * cut (not the stored column), so the ranking always shows the classes `recalculateAbc` would
   * write today. `now` is injectable for window probes (same precedent as `recalculateAbc`).
   */
  async listConsumptionRanking(
    actor: InventoryActorContext,
    query: RawRecord,
    now: Date = new Date(),
  ): Promise<ListConsumptionRankingResult> {
    const costsVisible = await this.resolveCostsVisible(actor);
    if (!costsVisible) throw organizationScopeRequired(); // ranking

    const limit = parseLimit(query.limit);
    const since = new Date(now.getTime() - ABC_WINDOW_DAYS * MILLIS_PER_DAY);
    const [ranking, consumption] = await Promise.all([
      this.repository.getConsumptionRanking(actor.tenantId, since, limit),
      this.repository.getConsumptionValues(actor.tenantId, since),
    ]);
    const classes = classifyAbc(consumption);

    const items = ranking.map((entry, index) => ({
      ...entry,
      abcClass: classes.get(entry.id) ?? "C",
      position: index + 1,
    }));

    return { items, limit };
  }

  async getItem(actor: InventoryActorContext, itemId: string): Promise<InventoryItemView> {
    const item = await this.repository.findItemWithSaldo(actor.tenantId, parseRequiredUuid(itemId, "itemId"));

    if (!item) {
      throw itemNotFound();
    }

    return item;
  }

  async updateItem(actor: InventoryActorContext, itemId: string, body: RawRecord): Promise<InventoryItemView> {
    await this.assertCostFieldsAllowed(actor, body);
    const current = await this.getItemEntity(actor, itemId);

    const itemType = parseOptionalItemType(body.item_type ?? body.itemType);
    const mayClearPrices = itemType === "equipment" ? await this.resolveCostsVisible(actor) : false;
    if (itemType === "equipment" && current.itemType !== "equipment" && !mayClearPrices) throw costFieldsForbidden();
    const price = (snake: string, camel: string) => {
      const raw = body[snake] !== undefined ? body[snake] : body[camel];
      return raw === null ? null : parseOptionalPrice(raw, camel);
    };
    const input: UpdateInventoryItemInput = {
      tenantId: actor.tenantId,
      itemId: parseRequiredUuid(itemId, "itemId"),
      // sku change is allowed but re-checked against the composite unique
      // (mirror fines numero_auto): duplicate in the same tenant is a 409.
      sku: parseOptionalSku(body.sku),
      name: parseOptionalName(body.name),
      unit: parseOptionalUnit(body.unit),
      minQuantity: parseNonNegativeNumber(body.min_quantity ?? body.minQuantity, "minQuantity"),
      maxQuantity: parseNonNegativeNumber(body.max_quantity ?? body.maxQuantity, "maxQuantity"),
      leadTimeDays: parseOptionalLeadTimeDays(body.lead_time_days ?? body.leadTimeDays),
      safetyStock: parseNonNegativeNumber(body.safety_stock ?? body.safetyStock, "safetyStock"),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      // Ω4C PR-08 — AutEM item fields. Inativar (is_active=false) preserva o histórico do ledger (sem hard delete).
      isFuel: readOptionalBoolean(body.is_fuel ?? body.isFuel, "isFuel"),
      itemType,
      purchasePrice: itemType === "equipment" && mayClearPrices ? null : price("purchase_price", "purchasePrice"),
      salePrice: itemType === "equipment" && mayClearPrices ? null : price("sale_price", "salePrice"),
      description: parseOptionalDescription(body.description),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.updateItem(input);

    if (!updated) {
      throw itemNotFound();
    }

    return this.getItem(actor, updated.id);
  }

  async listMovements(actor: InventoryActorContext, query: RawRecord): Promise<ListStockMovementsResult> {
    const input: ListStockMovementsInput = {
      tenantId: actor.tenantId,
      itemId: parseOptionalUuid(query.item_id ?? query.itemId, "itemId"),
      type: parseOptionalMovementType(query.type),
      workOrderId: parseOptionalUuid(query.work_order_id ?? query.workOrderId, "workOrderId"),
      cycleCountId: parseOptionalUuid(query.cycle_count_id ?? query.cycleCountId, "cycleCountId"),
      from: parseOptionalDate(query.from, "from"),
      to: parseOptionalDate(query.to, "to"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    return this.repository.listMovements(input);
  }

  /**
   * The movement flow. Domain rules validated here (R7.2), then the repository runs the TRANSACTIONAL part
   * (R7.1 per-custody saldo check + R7.3 moving average) so the ledger insert(s) and the avg_cost update commit
   * or fail together. LINK/UNLINK produce the sibling PAIR (D-Ω4C-INV-MOVEMENT-TYPES); the rest a single row.
   */
  async createMovement(actor: InventoryActorContext, body: RawRecord): Promise<CreateMovementOutcome> {
    const itemId = parseRequiredUuid(body.item_id ?? body.itemId, "itemId");
    const type = parseMovementType(body.type);

    // B-SEG-ORCAMENTO-ESTOQUE-PATIO — a rota abre ao restrito só para a entrada de compra. Saída, consumo, ajuste e
    // vínculo mexem no estoque da empresa inteira, e o custo avulso deles muda o valor consumido.
    if (type !== "entrada" && !(await this.resolveCostsVisible(actor))) throw organizationScopeRequired(); // so entrada

    if (type === "link" || type === "unlink") {
      const transfer = await this.createTransferMovement(actor, itemId, type, body);

      return { kind: "transfer", transfer };
    }

    const quantidade = parseQuantidade(body.quantidade ?? body.quantidade_sinalizada ?? body.quantidadeSinalizada, type);
    const unitCost = parseOptionalUnitCost(body.unit_cost ?? body.unitCost);
    const workOrderId = parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId");
    const vehicleId = parseOptionalUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    const reason = parseOptionalReason(body.reason);

    // R7.3 — an entrada without its cost would corrupt the moving average.
    if (type === "entrada" && unitCost === undefined) {
      throw new InventoryError(
        400,
        "STOCK_INVALID",
        "entrada_requires_unit_cost",
        "Movimento de entrada exige unitCost para recalcular o custo médio.",
      );
    }

    // R7.2 — consumo is always tied to a work order.
    if (type === "consumo" && workOrderId === undefined) {
      throw new InventoryError(
        400,
        "STOCK_INVALID",
        "consumo_requires_work_order",
        "Movimento de consumo exige workOrderId (consumo por OS).",
      );
    }

    // An ajuste must always explain itself (feeds the F7b variance report).
    if (type === "ajuste" && reason === undefined) {
      throw new InventoryError(
        400,
        "STOCK_INVALID",
        "ajuste_requires_reason",
        "Movimento de ajuste exige reason (justificativa).",
      );
    }

    // Ω4C PR-08 — custody of the single-row movement. `entrada` is ALWAYS BASE (D-Ω4C-INV-MOVEMENT-TYPES);
    // saida/consumo/ajuste accept the chosen custody (default BASE). The non-negative guard runs on THIS custody.
    let custody: StockCustody;
    let finalReason = reason;
    if (type === "entrada") {
      custody = { custodyType: "base" };
    } else {
      custody = await this.resolveCustody(actor, body);
      if (type === "saida") {
        // "Tipo de Saída" (allowlist v1). No dedicated column this slice → persisted into the free-text `reason`.
        const exitReason = parseOptionalExitReason(body.exit_reason ?? body.exitReason);
        finalReason = reason ?? exitReason;
      }
    }

    if (workOrderId !== undefined) {
      await this.assertWorkOrderReference(actor, workOrderId);
    }

    if (vehicleId !== undefined) {
      await this.assertVehicleReference(actor, vehicleId);
    }

    const movement = await this.repository.createMovement({
      tenantId: actor.tenantId,
      itemId,
      type,
      quantidadeSinalizada: signQuantity(type, quantidade),
      unitCost,
      workOrderId,
      vehicleId,
      reason: finalReason,
      custody,
      createdBy: actor.userId,
    });

    if (!movement) {
      throw invalidItemReferenceError();
    }

    return { kind: "single", movement };
  }

  /**
   * Ω4C PR-08 — LINK (BASE→custody) / UNLINK (custody→BASE). The custody must be a NON-BASE bucket; the
   * repository writes the sibling pair atomically and guards the ORIGIN balance (409 insufficient_balance).
   */
  private async createTransferMovement(
    actor: InventoryActorContext,
    itemId: string,
    type: "link" | "unlink",
    body: RawRecord,
  ): Promise<{ readonly from: StockMovement; readonly to: StockMovement }> {
    const quantity = parseQuantidade(body.quantidade ?? body.quantidade_sinalizada ?? body.quantidadeSinalizada, type);
    const reason = parseOptionalReason(body.reason);
    const custody = await this.resolveCustody(actor, body);

    if (custody.custodyType === "base") {
      throw invalidCustodyError(
        "Uma transferência (vincular/desvincular) exige uma custódia PROFISSIONAL ou VIATURA (não a BASE).",
      );
    }

    const transfer = await this.repository.createTransfer({
      tenantId: actor.tenantId,
      itemId,
      type,
      quantity,
      custody,
      reason,
      createdBy: actor.userId,
    });

    if (!transfer) {
      throw invalidItemReferenceError();
    }

    return transfer;
  }

  /**
   * Ω4C PR-08 (D-Ω4C-INV-LEDGER-IMMUTABLE) — estorno por movimento COMPENSATÓRIO. The original stays intact;
   * a compensating movement (opposite sign, same custody) is posted. 404 when missing; 409 when already reversed.
   */
  async reverseMovement(actor: InventoryActorContext, movementId: string, body: RawRecord): Promise<readonly StockMovement[]> {
    const reason = parseOptionalReason(body.reason);
    const result = await this.repository.reverseMovement({
      tenantId: actor.tenantId,
      movementId: parseRequiredUuid(movementId, "movementId"),
      reason,
      createdBy: actor.userId,
    });

    if (result.status === "not_found") {
      throw new InventoryError(404, "STOCK_MOVEMENT_NOT_FOUND", "not_found", "Stock movement was not found.");
    }
    if (result.status === "already_reversed") {
      throw movementAlreadyReversedError();
    }

    return result.movements;
  }

  /**
   * Ω4C PR-08 (D-Ω4C-INV-CUSTODY-SUMMARY) — per-custody quantities + labelled professionals/vehicles. Item is
   * validated in-tenant (404 cross-tenant); labels are the professional name / vehicle plate (NEVER CNH).
   */
  async custodySummary(actor: InventoryActorContext, itemId: string): Promise<CustodySummary> {
    const item = await this.getItem(actor, itemId);
    const raw = await this.repository.getCustodySummary(actor.tenantId, item.id);

    const ids = raw.professionals.map(entry => entry.operatorProfileId);
    const profiles = ids.length
      ? await (await createDefaultOperatorProfileService()).readableProfiles(actor, ids)
      : new Map<string, { fullName?: string | null }>();
    const professionals = raw.professionals.flatMap(entry => {
      const profile = profiles.get(entry.operatorProfileId);
      if (!profile) return []; // usuario-alvo=estoque-custodia
      return [{ operatorProfileId: entry.operatorProfileId, name: profile.fullName ?? null, qty: entry.qty }];
    });
    const vehicles = await Promise.all(
      raw.vehicles.map(async (entry) => ({
        vehicleId: entry.vehicleId,
        plate: (await this.resolveCustodyVehicleInfo(actor, entry.vehicleId))?.label ?? null,
        qty: entry.qty,
      })),
    );

    const professionalTotalQty = roundToDecimalPrecision(professionals.reduce((sum, entry) => sum + entry.qty, 0));
    const vehicleTotalQty = roundToDecimalPrecision(vehicles.reduce((sum, entry) => sum + entry.qty, 0));

    return {
      baseQty: raw.baseQty,
      professionalTotalQty,
      vehicleTotalQty,
      total: roundToDecimalPrecision(raw.baseQty + professionalTotalQty + vehicleTotalQty),
      professionals,
      vehicles,
    };
  }

  /**
   * B-SAN3-15a (P1, P2) — `GET /mobile/technician/stock`: o estoque sob a responsabilidade do ATOR. A custódia é
   * escolhida pelo servidor (`resolveActorStockCustody`): a profissional do cadastro ativo, a BASE para o ator sem
   * cadastro com papel `tenant_wide` (Pergunta 5 (a)), ou nenhuma (vazio honesto). `query` chega do controlador como
   * nos outros handlers e é IGNORADA: nada do pedido escolhe a custódia (T-B3). Só itens ATIVOS com saldo > 0.
   */
  async technicianStock(actor: InventoryActorContext, query: RawRecord): Promise<TechnicianStock> {
    void query;
    const generatedAt = new Date();
    const profile = await this.references.resolveActorOperatorProfile?.(actor);
    const custody = resolveActorStockCustody(actor, profile);

    if (!custody) {
      return { custody: null, items: [], generatedAt };
    }

    const balances = await this.repository.listCustodyBalances(actor.tenantId, custody);
    const items: TechnicianStockItem[] = [];
    for (const balance of balances) {
      const item = balance.item;
      if (!item || !item.isActive) continue;
      items.push({ itemId: item.id, sku: item.sku, name: item.name, unit: item.unit, available: balance.available });
    }

    return {
      custody: {
        ...custody,
        label: custody.custodyType === "base" ? BASE_CUSTODY_LABEL : (profile?.label ?? null),
      },
      items: items
        .filter((entry) => entry.available > 0)
        .sort((left, right) => left.name.localeCompare(right.name, "pt-BR") || left.sku.localeCompare(right.sku)),
      generatedAt,
    };
  }

  /** Server-owned custody used by material replay; request payloads never select the bucket. */
  async actorStockCustody(actor: InventoryActorContext): Promise<StockCustody | undefined> {
    try {
      const profile = await this.references.resolveActorOperatorProfile?.(actor);
      return resolveActorStockCustody(actor, profile);
    } catch (error) {
      if (error instanceof InventoryError && error.statusCode === 503) throw error;
      throw custodyLookupUnavailableError();
    }
  }

  /**
   * Ω4C PR-08b (D-Ω4C-INV-STOCK-DECREMENT) — the NON-AMPLIFIER seam consumed service→service by the fuel-log /
   * maintenance-item flows (NEVER the public movement API). The consumer passes ONLY which item + the LOCKED
   * quantity (liters / line quantity); the seam FIXES type=`saida`, source_type/source_id and the machine reason.
   * Custody defaults to BASE for existing consumers and may be server-selected for work-order material. Idempotent
   * by source (findExitBySource pre-check + the partial unique index backstop). The selected-custody non-negative
   * guard runs inside the tx → 409 insufficient_balance. Fuel (source_type=`fuel_log`) also
   * requires is_fuel=true → 422 item_not_fuel. NO permission of its own (like scheduleNextDueNotification, PR-06).
   */
  async createExitForSource(actor: InventoryActorContext, input: CreateExitForSourceInput): Promise<StockMovement> {
    const sourceType = input.sourceType;
    const sourceId = parseRequiredUuid(input.sourceId, "sourceId");
    const itemId = parseRequiredUuid(input.itemId, "itemId");
    const quantity = assertPositiveQuantity(input.quantity);
    const custody = normalizeExitCustody(input.custody);
    const workOrderId = input.workOrderId === undefined ? undefined : parseRequiredUuid(input.workOrderId, "workOrderId");
    const vehicleId = input.vehicleId === undefined ? undefined : parseRequiredUuid(input.vehicleId, "vehicleId");

    // Posse do item no tenant (404/422 cross-tenant) + regra de combustível (só para abastecimento interno).
    const item = await this.repository.findItemById(actor.tenantId, itemId);
    if (!item) {
      throw invalidStockItemReferenceError();
    }
    if (sourceType === "fuel_log" && !item.isFuel) {
      throw itemNotFuelError();
    }

    // Fast-path de idempotência (InMemory E Prisma): EXIT ATIVO da fonte → devolve-o (não posta 2º).
    const active = await this.findExitBySource(actor, sourceType, sourceId);
    if (active) {
      return active;
    }

    const movement = await this.repository.createExitForSource({
      tenantId: actor.tenantId,
      itemId,
      sourceType,
      sourceId,
      quantity,
      custody,
      workOrderId,
      vehicleId,
      reason: STOCK_EXIT_REASON_BY_SOURCE[sourceType],
      createdBy: actor.userId,
    });

    if (!movement) {
      throw invalidStockItemReferenceError();
    }

    return movement;
  }

  /** Tenant-scoped exact SKU lookup used by service-to-service sync handlers. */
  async correctMaterialQuantity(actor: InventoryActorContext, input: Omit<MaterialQuantityCorrectionInput, "tenantId" | "userId" | "itemId">): Promise<MaterialQuantityCorrectionResult> {
    if (!(actor.permissions ?? []).includes("stock_movements:create")) {
      throw new InventoryError(403, "FORBIDDEN", "permission_required", "A correção exige a permissão de movimentar estoque.");
    }
    const sourceId = input.sourceClientActionIds[0];
    if (!sourceId) throw materialCorrectionError("material_source_mismatch");
    const source = await this.repository.findExitBySource(actor.tenantId, "work_order_material", sourceId);
    if (!source || source.createdBy !== actor.userId || source.workOrderId !== input.workOrderId) {
      throw materialCorrectionError("material_source_mismatch");
    }
    return this.repository.correctMaterialQuantity({ ...input, tenantId: actor.tenantId, userId: actor.userId, itemId: source.itemId });
  }

  async findItemBySku(actor: InventoryActorContext, sku: string): Promise<InventoryItem | undefined> {
    return this.repository.findItemBySku(actor.tenantId, parseSku(sku));
  }

  /**
   * Ω4C PR-08b — undo the baixa of a source (deactivating an internal fuel log / soft-deleting a stock item). Posts
   * the compensating movement (ledger imutável). Missing / already reversed → no-op idempotente (`undefined`).
   */
  async removeExitForSource(
    actor: InventoryActorContext,
    sourceType: StockExitSourceType,
    sourceId: string,
  ): Promise<StockMovement | undefined> {
    return this.repository.removeExitForSource({
      tenantId: actor.tenantId,
      sourceType,
      sourceId: parseRequiredUuid(sourceId, "sourceId"),
      createdBy: actor.userId,
    });
  }

  /**
   * Ω4C PR-08b — the ACTIVE (not-yet-reversed) EXIT of a source, or `undefined`. Used for idempotency, for the
   * consumer's edit lock (an active baixa freezes the stock fields) and for the badge/derivation.
   */
  async findExitBySource(
    actor: InventoryActorContext,
    sourceType: StockExitSourceType,
    sourceId: string,
  ): Promise<StockMovement | undefined> {
    const exit = await this.repository.findExitBySource(actor.tenantId, sourceType, parseRequiredUuid(sourceId, "sourceId"));
    if (!exit) {
      return undefined;
    }

    return (await this.repository.isExitReversed(actor.tenantId, exit.id)) ? undefined : exit;
  }

  /**
   * Ω4C PR-08 — resolve + validate the custody triple from the body. App-rule (SEM CHECK, → 422 invalid_custody):
   * base → both refs empty; professional → operator profile set; vehicle → vehicle set. Dupla-camada de posse:
   * the resolver (→ 400 invalid_custody_reference cross-tenant) + the composite FK RESTRICT (23503) as backstop.
   */
  private async resolveCustody(actor: InventoryActorContext, body: RawRecord): Promise<StockCustody> {
    const custodyType = parseOptionalCustodyType(body.custody_type ?? body.custodyType) ?? "base";
    const operatorProfileId = parseOptionalUuid(body.custody_operator_profile_id ?? body.custodyOperatorProfileId, "custodyOperatorProfileId");
    const vehicleId = parseOptionalUuid(body.custody_vehicle_id ?? body.custodyVehicleId, "custodyVehicleId");

    if (custodyType === "base") {
      if (operatorProfileId !== undefined || vehicleId !== undefined) {
        throw invalidCustodyError("Custódia BASE não aceita profissional nem viatura.");
      }

      return { custodyType: "base" };
    }

    if (custodyType === "professional") {
      if (operatorProfileId === undefined || vehicleId !== undefined) {
        throw invalidCustodyError("Custódia PROFISSIONAL exige custodyOperatorProfileId (e nenhuma viatura).");
      }
      if (!(await this.resolveCustodyOperatorProfileInfo(actor, operatorProfileId))) {
        throw invalidCustodyReferenceError("custodyOperatorProfileId não referencia um profissional desta organização.");
      }

      return { custodyType: "professional", custodyOperatorProfileId: operatorProfileId };
    }

    // custodyType === "vehicle"
    if (vehicleId === undefined || operatorProfileId !== undefined) {
      throw invalidCustodyError("Custódia VIATURA exige custodyVehicleId (e nenhum profissional).");
    }
    if (!(await this.resolveCustodyVehicleInfo(actor, vehicleId))) {
      throw invalidCustodyReferenceError("custodyVehicleId não referencia uma viatura desta organização.");
    }

    return { custodyType: "vehicle", custodyVehicleId: vehicleId };
  }

  private async resolveCustodyOperatorProfileInfo(
    actor: InventoryActorContext,
    id: string,
  ): Promise<CustodyReferenceInfo | undefined> {
    const resolver = this.references.resolveCustodyOperatorProfile;

    return resolver ? resolver(actor, id) : undefined;
  }

  private async resolveCustodyVehicleInfo(actor: InventoryActorContext, id: string): Promise<CustodyReferenceInfo | undefined> {
    const resolver = this.references.resolveCustodyVehicle;

    return resolver ? resolver(actor, id) : undefined;
  }

  async getMovement(actor: InventoryActorContext, movementId: string): Promise<StockMovement> {
    const movement = await this.repository.findMovementById(
      actor.tenantId,
      parseRequiredUuid(movementId, "movementId"),
    );

    if (!movement) {
      throw new InventoryError(404, "STOCK_MOVEMENT_NOT_FOUND", "not_found", "Stock movement was not found.");
    }

    return movement;
  }

  /**
   * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 5) — o restrito por pátio/filial não pode INFORMAR custo ou preço
   * ao criar/alterar item: a recusa (`cost_fields_forbidden`) vem ANTES de qualquer gravação (C-04), inclusive antes
   * da leitura do item (não vaza existência). A entrada de compra com custo continua permitida (§1) e passa por
   * `createMovement`, não por aqui.
   */
  private async assertCostFieldsAllowed(actor: InventoryActorContext, body: RawRecord): Promise<void> {
    const costsVisible = await this.resolveCostsVisible(actor);
    if (!costsVisible && hasCostFields(body)) throw costFieldsForbidden(); // cadastro
  }

  private async getItemEntity(actor: InventoryActorContext, itemId: string): Promise<InventoryItem> {
    const item = await this.repository.findItemById(actor.tenantId, parseRequiredUuid(itemId, "itemId"));

    if (!item) {
      throw itemNotFound();
    }

    return item;
  }

  private async assertWorkOrderReference(actor: InventoryActorContext, workOrderId: string): Promise<void> {
    const resolver = this.references.resolveWorkOrder;
    const exists = resolver ? await resolver(actor, workOrderId) : false;

    if (!exists) {
      throw new InventoryError(
        400,
        "STOCK_INVALID",
        "invalid_work_order_reference",
        "workOrderId does not reference a work order in this organization.",
      );
    }
  }

  private async assertVehicleReference(actor: InventoryActorContext, vehicleId: string): Promise<void> {
    const resolver = this.references.resolveVehicle;
    const exists = resolver ? await resolver(actor, vehicleId) : false;

    if (!exists) {
      throw new InventoryError(
        400,
        "STOCK_INVALID",
        "invalid_vehicle_reference",
        "vehicleId does not reference a vehicle in this organization.",
      );
    }
  }
}

function itemNotFound(): InventoryError {
  return new InventoryError(404, "INVENTORY_ITEM_NOT_FOUND", "not_found", "Inventory item was not found.");
}

function invalidItemReferenceError(): InventoryError {
  return new InventoryError(
    400,
    "STOCK_INVALID",
    "invalid_item_reference",
    "itemId does not reference an inventory item in this organization.",
  );
}

/**
 * Ω4C PR-08b — the LOCKED quantity of the baixa (liters / line quantity) must be a finite value > 0. The consumer
 * already validated it; this is the seam's defensive guard (422 invalid_stock_exit_quantity).
 */
function assertPositiveQuantity(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new InventoryError(
      422,
      "STOCK_INVALID",
      "invalid_stock_exit_quantity",
      "A quantidade da baixa deve ser um número maior que zero.",
    );
  }

  return value;
}

/** The material seam accepts only BASE or one professional bucket; vehicle custody remains out of scope. */
function normalizeExitCustody(custody: StockCustody | undefined): StockCustody | undefined {
  if (custody === undefined) return undefined;

  if (custody.custodyType === "base") {
    if (custody.custodyOperatorProfileId !== undefined || custody.custodyVehicleId !== undefined) {
      throw invalidCustodyError("Custódia BASE não aceita profissional nem viatura.");
    }

    return { custodyType: "base" };
  }

  if (
    custody.custodyType !== "professional" ||
    custody.custodyOperatorProfileId === undefined ||
    custody.custodyVehicleId !== undefined
  ) {
    throw invalidCustodyError("A baixa por origem aceita somente a BASE ou uma custódia PROFISSIONAL.");
  }

  return {
    custodyType: "professional",
    custodyOperatorProfileId: parseRequiredUuid(custody.custodyOperatorProfileId, "custodyOperatorProfileId"),
  };
}

const memoryRepository = new InMemoryInventoryRepository();
let defaultServicePromise: Promise<InventoryService> | undefined;

export function createMemoryInventoryService(_coreService?: ICoreSaasService): InventoryService {
  return new InventoryService(memoryRepository, createDefaultReferenceResolvers());
}

export function getMemoryInventoryRepositoryForTests(): InMemoryInventoryRepository {
  return memoryRepository;
}

/**
 * `coreService` is optional: the inventory service never reads it (custody/reference resolvers are self-contained),
 * so the Ω4C PR-08b consumer resolvers (fuel-logs / maintenance-orders) can obtain the DEFAULT inventory service
 * — sharing the same singleton the inventory routes use in memory mode — without threading a core service.
 */
export async function createDefaultInventoryService(coreService?: ICoreSaasService): Promise<InventoryService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryInventoryService(coreService);
  }

  defaultServicePromise ??= createPrismaInventoryService();

  return defaultServicePromise;
}

export function resetInventoryRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

/**
 * Returns the SAME repository the default service reads/writes: the shared
 * in-memory singleton in memory mode (so API-created items/movements are visible),
 * or the Prisma-backed repository in `prisma` mode. Used by the fleet-alerts
 * orchestrator to run the R7.5 reorder-point producer without hand-rolling a
 * repository.
 */
export async function createDefaultInventoryRepository(): Promise<InventoryRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryRepository;
  }

  const { createPrismaInventoryRepository } = await import("./inventory-prisma.repository.js");

  return createPrismaInventoryRepository();
}

async function createPrismaInventoryService(): Promise<InventoryService> {
  const { createPrismaInventoryRepository } = await import("./inventory-prisma.repository.js");
  const repository = await createPrismaInventoryRepository();

  return new InventoryService(repository, createDefaultReferenceResolvers());
}

/**
 * B-SAN3-15a (P1b; Emenda 1, N-01) — o resolvedor do cadastro de profissional do ATOR, sobre um serviço de perfis
 * (o padrão, ou o do arnês). NÃO segue o `try/catch` que engole tudo de `resolveCustodyOperatorProfile`: sem cadastro
 * → `undefined`; id de usuário fora do formato UUID (`invalid_uuid`) → `undefined` (vazio honesto); QUALQUER outra
 * falha vira 503 com texto neutro (sem a mensagem crua) — nunca "sem cadastro".
 */
export function createActorOperatorProfileResolver(
  getProfiles: () => Promise<{ findByUserId(tenantId: string, userId: string): Promise<{ readonly id: string; readonly isActive: boolean; readonly fullName?: string } | undefined> }>,
): (actor: InventoryActorContext) => Promise<ActorOperatorProfile | undefined> {
  return async (actor) => {
    try {
      const profiles = await getProfiles();
      const profile = await profiles.findByUserId(actor.tenantId, actor.userId);

      return profile ? { id: profile.id, isActive: profile.isActive, label: profile.fullName ?? null } : undefined;
    } catch (error) {
      if (error instanceof OperatorProfileError && error.reason === "invalid_uuid") return undefined;
      throw custodyLookupUnavailableError();
    }
  };
}

/**
 * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 4) — resolve "enxerga custo/preço do estoque" sobre o LEITOR CANÔNICO
 * do alcance efetivo (`readEffectiveReach*`, nunca a leitura crua — REGRAS-DEV-2312). `true` = alcance de organização
 * inteira. Em memória (teste e desenvolvimento; `src/config/env.ts` a recusa em produção) não há alcance gravado, como na
 * trava por pátio. Falha na leitura vira 503: nunca "vê tudo" por falha.
 */
export async function resolveCostsVisibleForActor(actor: {
  readonly tenantId: string;
  readonly userId: string;
}): Promise<boolean> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return true;

  try {
    return (await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId })).organizationWide;
  } catch {
    throw accessScopeUnavailable();
  }
}

/**
 * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 5) — um campo de custo/preço CHEGOU no corpo de create/update de item?
 * `null` também conta (apagar o valor é alterá-lo). Só `purchase_price`/`sale_price` são graváveis no item; `avg_cost`
 * (custo médio) entra por defesa — a rota o ignora, mas o restrito que o enviar é recusado antes de qualquer gravação.
 */
function hasCostFields(body: RawRecord): boolean {
  return (
    body.purchase_price !== undefined ||
    body.purchasePrice !== undefined ||
    body.sale_price !== undefined ||
    body.salePrice !== undefined ||
    body.avg_cost !== undefined ||
    body.avgCost !== undefined
  );
}

/**
 * Builds tenant-scoped resolvers over the work-orders and vehicles default
 * services (shared singletons in memory mode). A cross-tenant or missing
 * reference resolves to `false`, surfacing as a 400 invalid reference.
 */
function createDefaultReferenceResolvers(): InventoryReferenceResolvers {
  return {
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — o leitor canônico do alcance decide quem vê custo/preço.
    resolveCostsVisible: resolveCostsVisibleForActor,
    resolveWorkOrder: async (actor, id) => {
      try {
        const service = await createDefaultWorkOrderService();
        await service.get(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    resolveVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        await service.get(actor, id);

        return true;
      } catch {
        return false;
      }
    },
    // Ω4C PR-08 — custody refs resolved tenant-scoped over the operator-profiles / vehicles default services.
    // A cross-tenant/missing id → undefined → 400 invalid_custody_reference. The LABEL is the professional name
    // / vehicle plate (NEVER CNH — §2.8/LGPD).
    resolveCustodyOperatorProfile: async (actor, id) => {
      try {
        const service = await createDefaultOperatorProfileService();
        const profile = await service.get(actor, id);

        return { label: profile.fullName ?? null };
      } catch {
        return undefined;
      }
    },
    // B-SAN3-15a (P1b) — o cadastro do próprio ator, pelo serviço padrão de perfis (singleton em memória).
    resolveActorOperatorProfile: createActorOperatorProfileResolver(createDefaultOperatorProfileService),
    resolveCustodyVehicle: async (actor, id) => {
      try {
        const service = await createDefaultVehicleService();
        const vehicle = await service.get(actor, id);

        return { label: vehicle.plate };
      } catch {
        return undefined;
      }
    },
  };
}
