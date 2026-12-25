import type { Permission, Role } from "../core-saas/permissions/catalog.js";

/**
 * F7a (Estoque) + Ω4C PR-08 — movement type domain (enum-app, validated at the service layer, SEM CHECK).
 * `link`/`unlink` are the BASE↔custody TRANSFER pair (two sibling rows sharing `transferGroupId`); the other
 * types are single-row. Corrections never rewrite history — a compensating movement (`/reverse`) is posted.
 */
export const STOCK_MOVEMENT_TYPES = ["entrada", "saida", "consumo", "ajuste", "link", "unlink"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

/**
 * Ω4C PR-08 (D-Ω4C-INV-CUSTODY-MODEL) — custody bucket a movement belongs to (enum-app, labels
 * BASE/PROFISSIONAL/VIATURA at the DTO boundary, SEM CHECK). `saldo(item, custody) = Σ quantidade_sinalizada`
 * filtered by custody — derived, NEVER a stored column.
 */
export const STOCK_CUSTODY_TYPES = ["base", "professional", "vehicle"] as const;
export type StockCustodyType = (typeof STOCK_CUSTODY_TYPES)[number];

/** Ω4C PR-08 (D-Ω4C-INV-ITEM-FIELDS) — item kind (enum-app, labels PRODUTO/EQUIPAMENTO, SEM CHECK). */
export const INVENTORY_ITEM_TYPES = ["product", "equipment"] as const;
export type InventoryItemType = (typeof INVENTORY_ITEM_TYPES)[number];

/**
 * Ω4C PR-08 — "Tipo de Saída" of an EXIT movement (enum-app allowlist v1, extensível, SEM CHECK). Only
 * "venda direta" was seen in a clean AutEM frame → we do not fabricate a taxonomy. Persisted into the
 * existing free-text `reason` column (no new column authorized for this slice).
 */
export const STOCK_EXIT_REASONS = ["direct_sale"] as const;
export type StockExitReason = (typeof STOCK_EXIT_REASONS)[number];

/**
 * The custody a movement (or a transfer leg) is attached to. App-rule (SEM CHECK, → 422 invalid_custody):
 * `base` → both refs undefined; `professional` → operatorProfileId set, vehicleId undefined; `vehicle` →
 * vehicleId set, operatorProfileId undefined.
 */
export type StockCustody = {
  readonly custodyType: StockCustodyType;
  readonly custodyOperatorProfileId?: string;
  readonly custodyVehicleId?: string;
};

/** F7b — ABC classes exist in the schema only; the F7a API never writes them. */
export const INVENTORY_ABC_CLASSES = ["A", "B", "C"] as const;
export type InventoryAbcClass = (typeof INVENTORY_ABC_CLASSES)[number];

export type InventoryActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

/**
 * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 4) — resolve se o ator ENXERGA custo/preço do estoque.
 * `true` = alcance de organização inteira (lê a empresa toda); `false` = restrito por pátio/filial (custo
 * vira `null` na resposta e custo enviado em create/update é recusado).
 */
export type ResolveCostsVisible = (actor: InventoryActorContext) => Promise<boolean>;

/**
 * Catalog item. The BALANCE IS NEVER A FIELD HERE (R7.1): saldo is derived from
 * the movement ledger (Σ quantidade_sinalizada) and surfaced only through
 * `InventoryItemWithSaldo`. `avgCost` is the moving average maintained on
 * `entrada` (R7.3); `abcClass` is read-only in F7a (populated by the F7b job).
 */
export type InventoryItem = {
  readonly id: string;
  readonly tenantId: string;
  readonly sku: string;
  readonly name: string;
  readonly unit: string;
  readonly minQuantity: number;
  readonly maxQuantity?: number;
  readonly abcClass?: InventoryAbcClass;
  readonly avgCost: number;
  readonly leadTimeDays?: number;
  readonly safetyStock?: number;
  readonly isActive: boolean;
  /** Ω4C PR-08 — AutEM item fields (additive). `salePrice`/`purchasePrice` are Decimal(12,2) attributes. */
  readonly isFuel: boolean;
  readonly itemType: InventoryItemType;
  readonly purchasePrice?: number;
  readonly salePrice?: number;
  readonly description?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Item plus the derived balance (computed, never stored). */
export type InventoryItemWithSaldo = InventoryItem & {
  readonly saldo: number;
};

/**
 * F7b — the item plus every DERIVED field the API surfaces (R7.5): `saldo`, the
 * `reorderPoint` (null when `leadTimeDays` is unknown) and `needsReorder`
 * (`saldo <= reorderPoint`). None of these are stored columns.
 */
export type InventoryItemView = InventoryItemWithSaldo & {
  readonly reorderPoint: number | null;
  readonly needsReorder: boolean;
};

/**
 * IMMUTABLE ledger entry — there is no update/delete surface for movements.
 * `quantidadeSinalizada` is SIGNED: + for entrada / positive ajuste, − for
 * saida / consumo / negative ajuste.
 */
export type StockMovement = {
  readonly id: string;
  readonly tenantId: string;
  readonly itemId: string;
  readonly type: StockMovementType;
  readonly quantidadeSinalizada: number;
  readonly unitCost?: number;
  readonly workOrderId?: string;
  readonly vehicleId?: string;
  readonly reason?: string;
  readonly cycleCountId?: string;
  /** Ω4C PR-08 — custody the row belongs to (base by default), the transfer pair and the reversal link. */
  readonly custodyType: StockCustodyType;
  readonly custodyOperatorProfileId?: string;
  readonly custodyVehicleId?: string;
  readonly transferGroupId?: string;
  readonly reversesMovementId?: string;
  /**
   * Ω4C PR-08b (D-Ω4C-INV-MOVEMENT-SOURCE) — proveniência da baixa automática (fuel_log|maintenance_item). Only
   * the EXIT (`saida`) posted by the seam carries them; the compensating reversal (and every manual/legacy row)
   * keeps them undefined. `sourceType` is a machine token, `sourceId` the fonte id in the SAME tenant (no PII).
   */
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly createdBy?: string;
  readonly createdAt: Date;
};

export type ListInventoryItemsInput = {
  readonly tenantId: string;
  readonly search?: string;
  readonly isActive?: boolean;
  /** F7b — restrict to a single ABC class (used to scope a cycle count snapshot). */
  readonly abcClass?: InventoryAbcClass;
  /** Derived filter (R7.1): true → saldo < min_quantity; false → saldo >= min_quantity. */
  readonly belowMin?: boolean;
  /** Derived filter (R7.5): true → saldo <= reorder_point (needs reposição). */
  readonly needsReorder?: boolean;
  readonly limit: number;
  readonly offset: number;
};

export type ListInventoryItemsResult = {
  readonly items: readonly InventoryItemView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

/** R7.4 — one active item and its consumption value over the ABC window. */
export type ItemConsumptionValue = {
  readonly id: string;
  readonly consumptionValue: number;
};

/** R7.4 — the class assignment applied to a single item by the ABC recalc. */
export type AbcClassAssignment = {
  readonly id: string;
  readonly abcClass: InventoryAbcClass;
};

/**
 * B-LEG-M13-08 (08b) — one ranked row: an ACTIVE item and its consumption totals over the ABC window
 * (Σ |quantidade_sinalizada| and Σ |qty| × (movement.unit_cost ?? item.avg_cost) of saida/consumo).
 */
export type ConsumptionRankingEntry = {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly consumedQuantity: number;
  readonly consumedValue: number;
};

/** B-LEG-M13-08 (08b) — a ranking row with its LIVE Pareto class and 1-based position. */
export type ItemConsumptionRank = ConsumptionRankingEntry & {
  readonly abcClass: InventoryAbcClass;
  readonly position: number;
};

/** B-LEG-M13-08 (08b) — the ranking result: same window/source as the ABC recalc (R7.4). */
export type ListConsumptionRankingResult = {
  readonly items: readonly ItemConsumptionRank[];
  readonly limit: number;
};

export type CreateInventoryItemInput = Omit<
  InventoryItem,
  "id" | "abcClass" | "avgCost" | "isActive" | "isFuel" | "itemType" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
  readonly isFuel?: boolean;
  readonly itemType?: InventoryItemType;
};

export type UpdateInventoryItemInput = Partial<
  Pick<
    InventoryItem,
    | "sku"
    | "name"
    | "unit"
    | "minQuantity"
    | "maxQuantity"
    | "leadTimeDays"
    | "safetyStock"
    | "isActive"
    | "isFuel"
    | "itemType"
    | "description"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly itemId: string;
  readonly purchasePrice?: number | null;
  readonly salePrice?: number | null;
};

export type ListStockMovementsInput = {
  readonly tenantId: string;
  readonly itemId?: string;
  readonly type?: StockMovementType;
  readonly workOrderId?: string;
  readonly cycleCountId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly limit: number;
  readonly offset: number;
};

export type ListStockMovementsResult = {
  readonly items: readonly StockMovement[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

/**
 * `quantidadeSinalizada` arrives ALREADY SIGNED (service applies the type sign). Single-row types only
 * (entrada/saida/consumo/ajuste); LINK/UNLINK go through `CreateTransferInput`. The custody the row lands in
 * is carried inline (base by default). The non-negative guard runs against THIS custody's balance.
 */
export type CreateStockMovementInput = {
  readonly tenantId: string;
  readonly itemId: string;
  readonly type: StockMovementType;
  readonly quantidadeSinalizada: number;
  readonly unitCost?: number;
  readonly workOrderId?: string;
  readonly vehicleId?: string;
  readonly reason?: string;
  /**
   * F7b — links an `ajuste` back to the cycle count that generated it (R7.6). NOT
   * settable through the public movement API (users cannot forge it); only the
   * cycle-count close flow sets it.
   */
  readonly cycleCountId?: string;
  readonly custody?: StockCustody;
  /**
   * Ω4C PR-08b — proveniência da baixa automática. NUNCA settable pelo movimento público (o parser da rota não os
   * lê); só o seam `createExitForSource` os fixa, junto com o índice parcial único de idempotência de origem.
   */
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly createdBy?: string;
};

/**
 * Ω4C PR-08 — a BASE↔custody TRANSFER (LINK/UNLINK). It writes TWO sibling rows in ONE transaction sharing a
 * `transferGroupId` (global Σ nets to zero). `custody` is the NON-BASE side: the destination on LINK, the
 * source on UNLINK. The non-negative guard runs against the ORIGIN (BASE on LINK; the custody on UNLINK).
 */
export type CreateTransferInput = {
  readonly tenantId: string;
  readonly itemId: string;
  readonly type: "link" | "unlink";
  readonly quantity: number;
  readonly custody: StockCustody;
  readonly reason?: string;
  readonly createdBy?: string;
};

/** Ω4C PR-08 — the two sibling rows a transfer produced. */
export type StockTransferResult = {
  readonly from: StockMovement;
  readonly to: StockMovement;
};

/** Ω4C PR-08 — reverse a movement (or the whole transfer group) with a compensating movement. */
export type ReverseStockMovementInput = {
  readonly tenantId: string;
  readonly movementId: string;
  readonly reason?: string;
  readonly createdBy?: string;
};

/**
 * Ω4C PR-08 — outcome of a reverse. `not_found` → 404; `already_reversed` → 409 (a compensating movement
 * already points at the target); `ok` → the compensating movement(s). An overdraw raises 409
 * insufficient_balance from inside the transaction (the original stays intact — imutabilidade).
 */
export type ReverseStockMovementResult =
  | { readonly status: "ok"; readonly movements: readonly StockMovement[] }
  | { readonly status: "not_found" }
  | { readonly status: "already_reversed" };

/**
 * Ω4C PR-08 (D-Ω4C-INV-CUSTODY-SUMMARY) — raw per-custody aggregation (derived, never a column). The service
 * resolves the operator-profile/vehicle LABELS (name/plate — NEVER CNH) over this shape.
 */
export type CustodySummaryRaw = {
  readonly baseQty: number;
  readonly professionals: readonly { readonly operatorProfileId: string; readonly qty: number }[];
  readonly vehicles: readonly { readonly vehicleId: string; readonly qty: number }[];
};

/** Ω4C PR-08 — a resolved custody reference (LABEL only: professional name / vehicle plate — NEVER CNH). */
export type CustodyReferenceInfo = {
  readonly label: string | null;
};

/** Ω4C PR-08 — the "Resumo por custódia" tab: per-bucket quantities + labelled professionals/vehicles. */
export type CustodySummary = {
  readonly baseQty: number;
  readonly professionalTotalQty: number;
  readonly vehicleTotalQty: number;
  readonly total: number;
  readonly professionals: readonly { readonly operatorProfileId: string; readonly name: string | null; readonly qty: number }[];
  readonly vehicles: readonly { readonly vehicleId: string; readonly plate: string | null; readonly qty: number }[];
};

/**
 * B-SAN3-15a (P1) — o saldo POR ITEM numa custódia (profissional de um perfil ou a BASE), derivado do razão. `item` é
 * o item da mesma organização (indefinido só em dado corrompido: a FK composta o garante). Nunca é coluna.
 */
export type CustodyItemBalance = {
  readonly item: InventoryItem | undefined;
  readonly available: number;
};

/**
 * B-SAN3-15a (P1b) — o cadastro de profissional do ATOR (organização e usuário vêm do token). Só o que a escolha da
 * custódia precisa: o id (nunca vai à resposta), se está ativo e o nome do profissional (o rótulo da custódia).
 */
export type ActorOperatorProfile = {
  readonly id: string;
  readonly isActive: boolean;
  readonly label: string | null;
};

/** B-SAN3-15a (P1, P2) — a custódia escolhida pelo servidor para o ator, com o rótulo que a tela mostra. */
export type TechnicianStockCustody = StockCustody & {
  readonly label: string | null;
};

/** B-SAN3-15a (P2) — uma linha do estoque do técnico: só o que o app mostra (nunca custo nem ids de custódia). */
export type TechnicianStockItem = {
  readonly itemId: string;
  readonly sku: string;
  readonly name: string;
  readonly unit: string;
  readonly available: number;
};

/** B-SAN3-15a (P1, P2) — `custody: null` e `items: []` é o vazio honesto do ator sem custódia (nunca um erro). */
export type TechnicianStock = {
  readonly custody: TechnicianStockCustody | null;
  readonly items: readonly TechnicianStockItem[];
  readonly generatedAt: Date;
};

/**
 * B-SAN3-15a (P1b + N-01) — a consulta do cadastro de profissional falhou por um motivo que não é "não há cadastro".
 * Nunca vira "sem cadastro" (custody null): 503 com texto neutro, sem a mensagem crua do erro.
 */
export function custodyLookupUnavailableError(): InventoryError {
  return new InventoryError(
    503,
    "STOCK_UNAVAILABLE",
    "custody_lookup_unavailable",
    "Não foi possível consultar o seu cadastro de profissional agora. Nada foi alterado; tente novamente em instantes.",
  );
}

/** Ω4C PR-08 — the movement-create outcome: a single row, or the LINK/UNLINK sibling pair. */
export type CreateMovementOutcome =
  | { readonly kind: "single"; readonly movement: StockMovement }
  | { readonly kind: "transfer"; readonly transfer: StockTransferResult };

/**
 * Ω4C PR-08b (D-Ω4C-INV-STOCK-DECREMENT) — the CONSUMER sources that trigger an automatic stock EXIT (baixa). The
 * seam FIXES the whole movement (type=`saida`, source_type/source_id, machine reason) — the consumer says which item
 * and, for work-order material, the server-resolved custody. The quantity is LOCKED at the origin.
 */
export const STOCK_EXIT_SOURCE_TYPES = ["fuel_log", "maintenance_item", "work_order_material"] as const;
export type StockExitSourceType = (typeof STOCK_EXIT_SOURCE_TYPES)[number];

/** Ω4C PR-08b — the machine `reason` token of the baixa, per source (NOT PII, §2.8 — a máquina, não texto livre). */
export const STOCK_EXIT_REASON_BY_SOURCE: Record<StockExitSourceType, string> = {
  fuel_log: "baixa_abastecimento_interno",
  maintenance_item: "baixa_manutencao",
  work_order_material: "baixa_material_os",
};

/** Ω4C PR-08b — the non-amplifier contract the consumer passes to `createExitForSource` (service→service). */
export type CreateExitForSourceInput = {
  readonly sourceType: StockExitSourceType;
  readonly sourceId: string;
  readonly itemId: string;
  readonly quantity: number;
  readonly custody?: StockCustody;
  readonly workOrderId?: string;
  readonly vehicleId?: string;
};

/** Ω4C PR-08b — repository-level EXIT create (guard + idempotent insert inside ONE tx). */
export type CreateStockExitForSourceInput = {
  readonly tenantId: string;
  readonly itemId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly quantity: number;
  readonly custody?: StockCustody;
  readonly workOrderId?: string;
  readonly vehicleId?: string;
  readonly reason: string;
  readonly createdBy?: string;
};

/** Ω4C PR-08b — repository-level compensating reversal of a source's EXIT (no-op when missing/already reversed). */
export type RemoveStockExitForSourceInput = {
  readonly tenantId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly reason?: string;
  readonly createdBy?: string;
};

/** Rebuild the exact custody bucket recorded on an immutable ledger movement. */
export function custodyOfMovement(movement: StockMovement): StockCustody {
  return {
    custodyType: movement.custodyType,
    custodyOperatorProfileId: movement.custodyOperatorProfileId,
    custodyVehicleId: movement.custodyVehicleId,
  };
}

export class InventoryError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "InventoryError";
  }
}

/** R7.1 — the 409 raised when a negative movement would overdraw the balance. */
export function insufficientBalanceError(saldoAtual: number): InventoryError {
  return new InventoryError(
    409,
    "STOCK_INVALID",
    "insufficient_balance",
    `Saldo insuficiente para o movimento: o saldo atual do item é ${saldoAtual}.`,
  );
}

/** P6 — composite unique (tenant_id, sku): duplicate in the SAME tenant is a 409. */
export function duplicateSkuError(): InventoryError {
  return new InventoryError(
    409,
    "INVENTORY_ITEM_CONFLICT",
    "duplicate_sku",
    "An inventory item with this sku already exists in this organization.",
  );
}

/**
 * Ω4C PR-08 — the custody triple is inconsistent (app-rule, SEM CHECK): base wants both refs empty;
 * professional wants an operator profile; vehicle wants a vehicle. 422 (semantic conflict).
 */
export function invalidCustodyError(reason: string): InventoryError {
  return new InventoryError(422, "STOCK_INVALID", "invalid_custody", reason);
}

/** Ω4C PR-08 — the custody profile/vehicle does not resolve in this tenant (dupla-camada: resolver → 400). */
export function invalidCustodyReferenceError(reason: string): InventoryError {
  return new InventoryError(400, "STOCK_INVALID", "invalid_custody_reference", reason);
}

/** Ω4C PR-08 — the movement (or its transfer group) already has a compensating reversal (idempotência do estorno). */
export function movementAlreadyReversedError(): InventoryError {
  return new InventoryError(
    409,
    "STOCK_MOVEMENT_CONFLICT",
    "movement_already_reversed",
    "Este movimento já foi estornado — o razão é imutável, não estorne duas vezes.",
  );
}

/**
 * B-O6R-04a (V3) — o grupo de transferência de um movimento tem perna de OUTRO item. Um grupo legítimo é sempre
 * do mesmo item (vincular/desvincular); perna alheia é dado corrompido — recusa (409) em vez de travar um 2º item.
 */
export function transferGroupInconsistentError(): InventoryError {
  return new InventoryError(
    409,
    "STOCK_MOVEMENT_CONFLICT",
    "transfer_group_inconsistent",
    "Este movimento pertence a uma transferência inconsistente (pernas de itens diferentes) e não pode ser estornado.",
  );
}

/**
 * B-O6R-04a — o banco não atendeu a tempo (contenção de trava, conflito de serialização, impasse ou fila de
 * conexões). NADA foi gravado; repetir resolve. 503 em vez do 400 cru que o erro de banco virava.
 */
export function stockBusyError(): InventoryError {
  return new InventoryError(
    503,
    "STOCK_UNAVAILABLE",
    "stock_busy",
    "O estoque está ocupado com outra movimentação deste item. Nada foi gravado; tente novamente em instantes.",
  );
}

/** Ω4C PR-08b — the automatic EXIT (baixa) points at an item that does not resolve in this tenant. */
export function invalidStockItemReferenceError(): InventoryError {
  return new InventoryError(
    422,
    "STOCK_INVALID",
    "invalid_stock_item_reference",
    "stockItemId não referencia um item de estoque desta organização.",
  );
}

/** Ω4C PR-08b — internal fueling only decrements a FUEL item (is_fuel=true). */
export function itemNotFuelError(): InventoryError {
  return new InventoryError(
    422,
    "STOCK_INVALID",
    "item_not_fuel",
    "O item de estoque informado não é combustível (is_fuel=false) — só combustível baixa no abastecimento interno.",
  );
}

/**
 * Ω4C PR-08b — a baixa desta origem já foi ESTORNADA; re-baixar exige uma nova entidade-fonte. O ledger é imutável
 * (efeito ONE-SHOT por entidade — parada honesta D-007). Backstop do índice parcial único ao tentar re-postar.
 */
export function stockBaixaReversedError(): InventoryError {
  return new InventoryError(
    409,
    "STOCK_MOVEMENT_CONFLICT",
    "stock_baixa_reversed",
    "A baixa desta origem já foi estornada — re-baixar exige uma nova entidade (efeito one-shot, ledger imutável).",
  );
}

/**
 * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 5) — usuário restrito enviando `purchase_price`, `sale_price`
 * ou custo em create/update de item. A recusa vem ANTES de qualquer gravação (C-04): nada é persistido.
 */
export function costFieldsForbidden(): InventoryError {
  return new InventoryError(
    403,
    "FORBIDDEN",
    "cost_fields_forbidden",
    "Só quem vê a empresa inteira informa custo ou preço.",
  );
}

/**
 * B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1, §3 item 5) — 403 `organization_scope_required`: o ranking por valor (a própria
 * ordem já revela o valor) e os movimentos que não são entrada de compra.
 */
export function organizationScopeRequired(): InventoryError {
  return new InventoryError(
    403,
    "FORBIDDEN",
    "organization_scope_required",
    "Só quem vê a empresa inteira pode fazer isto no estoque.",
  );
}

/** O alcance da pessoa não pôde ser lido: a rota responde 503 e nada é mostrado nem gravado. */
export function accessScopeUnavailable(): InventoryError {
  return new InventoryError(
    503,
    "STOCK_UNAVAILABLE",
    "access_scope_unavailable",
    "Não foi possível conferir o seu acesso agora. Nada foi alterado; tente de novo.",
  );
}
