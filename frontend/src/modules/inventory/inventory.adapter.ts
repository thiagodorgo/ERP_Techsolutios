import { formatBRL } from "../registry/service-catalog/service-catalog.adapter";
import type {
  AbcRecalculateSummary,
  CustodyMovementFieldError,
  CustodySummary,
  InventoryAbcClass,
  InventoryItem,
  InventoryItemCreatePayload,
  InventoryItemDraft,
  InventoryItemFieldError,
  InventoryItemType,
  InventoryItemsData,
  InventoryPagination,
  InventorySource,
  InventoryStatusFilter,
  StockCustodyType,
  StockEntryPayload,
  StockExitPayload,
  StockExitReason,
  StockMovement,
  StockMovementCreatePayload,
  StockMovementDraft,
  StockMovementFieldError,
  StockMovementType,
  StockTransferPayload,
  StockMovementsData,
} from "./inventory.types";

const SKU_MAX = 60;
const NAME_MAX = 160;
const UNIT_MAX = 12;
const REASON_MAX = 500;

// Reexport do formatador de moeda do repo (fonte única — Catálogo de Serviço).
export { formatBRL };

// ── Tipo de movimento: token técnico -> rótulo PT-BR + tom do Chip ───────────
// entrada=sucesso, saída=perigo, consumo=aviso, ajuste=neutro. Ω4C PR-08: vincular=azul, desvincular=verde.
type MovementTone = "default" | "warning" | "success" | "danger" | "info";
const STOCK_MOVEMENT_TYPE_META: Record<StockMovementType, { label: string; tone: MovementTone }> = {
  entrada: { label: "Entrada", tone: "success" },
  saida: { label: "Saída", tone: "danger" },
  consumo: { label: "Consumo", tone: "warning" },
  ajuste: { label: "Ajuste", tone: "default" },
  link: { label: "Vincular", tone: "info" },
  unlink: { label: "Desvincular", tone: "success" },
};

const STOCK_MOVEMENT_TYPE_VALUES = Object.keys(STOCK_MOVEMENT_TYPE_META) as StockMovementType[];
// Só os 4 tipos base entram no filtro/seletor de tipo da aba Movimentações; link/unlink têm sub-modais próprios.
const STOCK_MOVEMENT_FILTER_TYPES: readonly StockMovementType[] = ["entrada", "saida", "consumo", "ajuste"];
const ABC_CLASS_VALUES: readonly InventoryAbcClass[] = ["A", "B", "C"];

export function isStockMovementType(value: string | null | undefined): value is StockMovementType {
  return typeof value === "string" && STOCK_MOVEMENT_TYPE_VALUES.includes(value as StockMovementType);
}

export function isAbcClass(value: string | null | undefined): value is InventoryAbcClass {
  return typeof value === "string" && ABC_CLASS_VALUES.includes(value as InventoryAbcClass);
}

export function getMovementTypeLabel(type: StockMovementType): string {
  return STOCK_MOVEMENT_TYPE_META[type]?.label ?? "—";
}

export function getMovementTypeTone(type: StockMovementType) {
  return STOCK_MOVEMENT_TYPE_META[type]?.tone ?? ("default" as const);
}

export const STOCK_MOVEMENT_TYPE_OPTIONS = STOCK_MOVEMENT_FILTER_TYPES.map((value) => ({
  value,
  label: STOCK_MOVEMENT_TYPE_META[value].label,
}));

// ── Ω4C PR-08 — custódia: rótulos PT-BR + opções de destino/origem/tipo/saída ────────────────
const STOCK_CUSTODY_TYPE_LABEL: Record<StockCustodyType, string> = {
  base: "Base",
  professional: "Profissional",
  vehicle: "Viatura",
};

export function getCustodyTypeLabel(custodyType: StockCustodyType): string {
  return STOCK_CUSTODY_TYPE_LABEL[custodyType] ?? "Base";
}

const CUSTODY_TYPE_VALUES: readonly StockCustodyType[] = ["base", "professional", "vehicle"];

export function isCustodyType(value: string | null | undefined): value is StockCustodyType {
  return typeof value === "string" && CUSTODY_TYPE_VALUES.includes(value as StockCustodyType);
}

// Destino de Vincular/Desvincular — só Profissional ou Viatura (a BASE é a contraparte fixa).
export const CUSTODY_TARGET_OPTIONS: readonly { value: "professional" | "vehicle"; label: string }[] = [
  { value: "professional", label: "Profissional" },
  { value: "vehicle", label: "Viatura" },
];

// Origem de Saída — Base, Profissional ou Viatura.
export const CUSTODY_ORIGIN_OPTIONS: readonly { value: StockCustodyType; label: string }[] = [
  { value: "base", label: "Base" },
  { value: "professional", label: "Profissional" },
  { value: "vehicle", label: "Viatura" },
];

// Tipo do item (AutEM): Produto / Equipamento (EQUIPAMENTO oculta Compra/Venda no front).
const INVENTORY_ITEM_TYPE_LABEL: Record<InventoryItemType, string> = {
  product: "Produto",
  equipment: "Equipamento",
};

export function getItemTypeLabel(itemType: InventoryItemType): string {
  return INVENTORY_ITEM_TYPE_LABEL[itemType] ?? "Produto";
}

export function isInventoryItemType(value: string | null | undefined): value is InventoryItemType {
  return value === "product" || value === "equipment";
}

export const INVENTORY_ITEM_TYPE_OPTIONS: readonly { value: InventoryItemType; label: string }[] = [
  { value: "product", label: "Produto" },
  { value: "equipment", label: "Equipamento" },
];

// "Tipo de Saída" (allowlist v1) — só "Venda direta" visto em frame limpo (não fabricar taxonomia).
const STOCK_EXIT_REASON_LABEL: Record<StockExitReason, string> = {
  direct_sale: "Venda direta",
};

export function getExitReasonLabel(reason: StockExitReason): string {
  return STOCK_EXIT_REASON_LABEL[reason] ?? "Venda direta";
}

export const STOCK_EXIT_REASON_OPTIONS: readonly { value: StockExitReason; label: string }[] = [
  { value: "direct_sale", label: "Venda direta" },
];

// ── Situação de reposição (Chip real a partir do `belowMin` do servidor) ─────
export function getReplenishmentLabel(belowMin: boolean): string {
  return belowMin ? "Abaixo do mínimo" : "OK";
}

export function getReplenishmentTone(belowMin: boolean): "warning" | "success" {
  return belowMin ? "warning" : "success";
}

// Classe ABC só é populada pelo F7b — null renderiza "—".
export function getAbcClassLabel(abcClass: InventoryAbcClass | null): string {
  return abcClass ?? "—";
}

// ── Ponto de pedido / reposição sugerida (F7b · R7.5) ────────────────────────
// `needsReorder` (saldo ≤ ponto de pedido) → chip de PERIGO "Repor" com cor+rótulo.
// É apenas SUGESTÃO: o chip sinaliza a reposição, sem automatizar a compra (B-SAN3-06a: sem link — a tela de
// Pedidos de compra saiu do menu e da rota).
export const REORDER_CHIP = { label: "Repor", tone: "danger" as const };

export function getReorderChipLabel(): string {
  return REORDER_CHIP.label;
}

export function getReorderChipTone(): "danger" {
  return REORDER_CHIP.tone;
}

// Ponto de pedido formatado ("—" quando o servidor ainda não o calculou).
export function formatReorderPoint(reorderPoint: number | null | undefined, unit?: string): string {
  return formatQuantity(reorderPoint, unit);
}

// ── Recálculo ABC (F7b · R7.4 — Pareto por valor de consumo 12m) ─────────────
export function adaptAbcRecalculateResponse(response: unknown): AbcRecalculateSummary {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  return {
    A: readNumber(data, ["A", "a"]) ?? 0,
    B: readNumber(data, ["B", "b"]) ?? 0,
    C: readNumber(data, ["C", "c"]) ?? 0,
    recalculatedAt: readString(data, ["recalculatedAt", "recalculated_at"]) ?? null,
  };
}

// Resumo textual do recálculo para a confirmação de sucesso.
export function formatAbcRecalcSummary(summary: AbcRecalculateSummary): string {
  const total = summary.A + summary.B + summary.C;
  const format = (value: number) => value.toLocaleString("pt-BR");
  return `Classe A: ${format(summary.A)} · Classe B: ${format(summary.B)} · Classe C: ${format(summary.C)} · Total: ${format(total)} item(ns)`;
}

// ── Adaptação de respostas (envelope {data:{items,pagination}}) ──────────────
export function adaptInventoryItemsResponse(response: unknown, source: InventorySource = "api", fallbackReason?: string): InventoryItemsData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptInventoryItem(item)).filter((item): item is InventoryItem => Boolean(item));
  // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — o topo da lista carrega o sinal do ator (a lista vazia ainda o guarda).
  const costsVisible =
    readBoolean(dataRecord ?? {}, ["costsVisible", "costs_visible"]) ??
    readBoolean(payload ?? {}, ["costsVisible", "costs_visible"]) ??
    true;

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
    costsVisible,
  };
}

export function adaptInventoryItemResponse(response: unknown): InventoryItem | null {
  const payload = readRecord(response);
  return adaptInventoryItem(readRecord(payload?.data) ?? response);
}

export function adaptStockMovementsResponse(response: unknown, source: InventorySource = "api", fallbackReason?: string): StockMovementsData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptStockMovement(item)).filter((item): item is StockMovement => Boolean(item));

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptStockMovementResponse(response: unknown): StockMovement | null {
  const payload = readRecord(response);
  return adaptStockMovement(readRecord(payload?.data) ?? response);
}

function adaptInventoryItem(input: unknown): InventoryItem | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const sku = readString(item, ["sku"]);
  const name = readString(item, ["name", "nome"]);
  if (!id || !sku || !name) return null;

  const minQuantity = readNumber(item, ["minQuantity", "min_quantity"]) ?? 0;
  const saldo = readNumber(item, ["saldo"]) ?? 0;
  const abcRaw = readString(item, ["abcClass", "abc_class"]);
  const reorderPoint = readNullableNumber(item, ["reorderPoint", "reorder_point"]);
  const itemTypeRaw = readString(item, ["itemType", "item_type"]);

  return {
    id,
    sku,
    name,
    unit: readString(item, ["unit", "unidade"]) ?? "un",
    minQuantity,
    maxQuantity: readNullableNumber(item, ["maxQuantity", "max_quantity"]),
    abcClass: isAbcClass(abcRaw) ? abcRaw : null,
    avgCost: readNullableNumber(item, ["avgCost", "avg_cost"]),
    leadTimeDays: readNullableNumber(item, ["leadTimeDays", "lead_time_days"]),
    safetyStock: readNullableNumber(item, ["safetyStock", "safety_stock"]),
    // F7b — ponto de pedido computado no servidor; needsReorder deriva de saldo ≤ ponto.
    reorderPoint,
    needsReorder: readBoolean(item, ["needsReorder", "needs_reorder"]) ?? (reorderPoint != null && saldo <= reorderPoint),
    saldo,
    // O servidor computa `belowMin`; se a flag faltar, deriva do saldo × mínimo.
    belowMin: readBoolean(item, ["belowMin", "below_min"]) ?? saldo < minQuantity,
    // Ω4C PR-08 — campos AutEM do item (defaults resilientes quando o backend antigo não os manda).
    isFuel: readBoolean(item, ["isFuel", "is_fuel"]) ?? false,
    itemType: isInventoryItemType(itemTypeRaw) ? itemTypeRaw : "product",
    purchasePrice: readNullableNumber(item, ["purchasePrice", "purchase_price"]),
    salePrice: readNullableNumber(item, ["salePrice", "sale_price"]),
    description: readNullableString(item, ["description", "descricao"]),
    isActive: readBoolean(item, ["isActive", "is_active"]) ?? true,
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — mock/legado sem o sinal vira true (não esconde custo em demo).
    costsVisible: readBoolean(item, ["costsVisible", "costs_visible"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

function adaptStockMovement(input: unknown): StockMovement | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const itemId = readString(item, ["itemId", "item_id"]);
  const typeRaw = readString(item, ["type", "tipo"]);
  if (!id || !itemId || !isStockMovementType(typeRaw)) return null;

  const custodyRaw = readString(item, ["custodyType", "custody_type"]);

  return {
    id,
    itemId,
    type: typeRaw,
    quantidadeSinalizada: readNumber(item, ["quantidadeSinalizada", "quantidade_sinalizada"]) ?? 0,
    unitCost: readNullableNumber(item, ["unitCost", "unit_cost"]),
    workOrderId: readNullableString(item, ["workOrderId", "work_order_id"]),
    vehicleId: readNullableString(item, ["vehicleId", "vehicle_id"]),
    reason: readNullableString(item, ["reason", "motivo"]),
    // Ω4C PR-08 — custódia + par de transferência + vínculo de estorno (default "base" p/ movimento legado).
    custodyType: isCustodyType(custodyRaw) ? custodyRaw : "base",
    custodyOperatorProfileId: readNullableString(item, ["custodyOperatorProfileId", "custody_operator_profile_id"]),
    custodyVehicleId: readNullableString(item, ["custodyVehicleId", "custody_vehicle_id"]),
    transferGroupId: readNullableString(item, ["transferGroupId", "transfer_group_id"]),
    reversesMovementId: readNullableString(item, ["reversesMovementId", "reverses_movement_id"]),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    createdBy: readNullableString(item, ["createdBy", "created_by"]),
  };
}

// ── Ω4C PR-08 — Resumo por custódia (GET /inventory-items/:id/custody-summary) ───────────────
export function adaptCustodySummaryResponse(response: unknown, itemId: string): CustodySummary {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload ?? {};
  const professionalsRaw = readArray(data.professionals) ?? [];
  const vehiclesRaw = readArray(data.vehicles) ?? [];

  const professionals = professionalsRaw
    .map((entry) => readRecord(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map((entry) => ({
      operatorProfileId: readString(entry, ["operatorProfileId", "operator_profile_id"]) ?? "",
      // §2.8/LGPD: só o nome como rótulo — NUNCA CNH.
      name: readNullableString(entry, ["name", "nome"]),
      qty: readNumber(entry, ["qty", "quantidade", "quantity"]) ?? 0,
    }))
    .filter((entry) => entry.operatorProfileId);

  const vehicles = vehiclesRaw
    .map((entry) => readRecord(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
    .map((entry) => ({
      vehicleId: readString(entry, ["vehicleId", "vehicle_id"]) ?? "",
      plate: readNullableString(entry, ["plate", "placa"]),
      qty: readNumber(entry, ["qty", "quantidade", "quantity"]) ?? 0,
    }))
    .filter((entry) => entry.vehicleId);

  return {
    itemId: readString(data, ["itemId", "item_id"]) ?? itemId,
    baseQty: readNumber(data, ["baseQty", "base_qty"]) ?? 0,
    professionalTotalQty: readNumber(data, ["professionalTotalQty", "professional_total_qty"]) ?? 0,
    vehicleTotalQty: readNumber(data, ["vehicleTotalQty", "vehicle_total_qty"]) ?? 0,
    total: readNumber(data, ["total"]) ?? 0,
    professionals,
    vehicles,
  };
}

// Estorno / transferência devolvem { movements: [...] } — projeta a lista de movimentos gerados.
export function adaptStockMovementsListResponse(response: unknown): StockMovement[] {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const rows = readArray(data?.movements) ?? readArray(payload?.movements) ?? [];
  return rows.map((row) => adaptStockMovement(row)).filter((row): row is StockMovement => Boolean(row));
}

// ── Filtros (client-side sobre a janela carregada) ───────────────────────────
export type InventoryItemFilterCriteria = {
  readonly search: string;
  readonly isActive: InventoryStatusFilter;
  readonly belowMin?: boolean;
  // F7b — filtro "Precisa repor" (saldo ≤ ponto de pedido).
  readonly needsReorder?: boolean;
};

export function filterInventoryItems(items: readonly InventoryItem[], criteria: InventoryItemFilterCriteria): InventoryItem[] {
  const search = normalize(criteria.search);

  return items.filter((item) => {
    if (criteria.isActive === "active" && !item.isActive) return false;
    if (criteria.isActive === "inactive" && item.isActive) return false;
    if (criteria.belowMin && !item.belowMin) return false;
    if (criteria.needsReorder && !item.needsReorder) return false;

    if (!search) return true;
    return [
      item.sku,
      item.name,
      item.unit,
      getAbcClassLabel(item.abcClass),
      getReplenishmentLabel(item.belowMin),
      item.needsReorder ? getReorderChipLabel() : "",
    ]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

export type StockMovementFilterCriteria = {
  readonly search: string;
  readonly type?: StockMovementType;
  readonly itemId?: string;
  readonly resolveItemLabel?: (itemId: string) => string | undefined;
  readonly resolveWorkOrderCode?: (workOrderId: string) => string | undefined;
};

export function filterStockMovements(movements: readonly StockMovement[], criteria: StockMovementFilterCriteria): StockMovement[] {
  const search = normalize(criteria.search);

  return movements.filter((movement) => {
    if (criteria.type && movement.type !== criteria.type) return false;
    if (criteria.itemId && movement.itemId !== criteria.itemId) return false;

    if (!search) return true;
    const itemLabel = criteria.resolveItemLabel?.(movement.itemId) ?? "";
    const workOrderCode = movement.workOrderId ? criteria.resolveWorkOrderCode?.(movement.workOrderId) ?? "" : "";
    return [itemLabel, workOrderCode, movement.reason ?? "", getMovementTypeLabel(movement.type)]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

// ── Validação do item (SEM saldo — derivado; SEM classe ABC — F7b) ───────────
export function validateInventoryItem(input: InventoryItemDraft): InventoryItemFieldError[] {
  const errors: InventoryItemFieldError[] = [];

  const sku = (input.sku ?? "").trim();
  if (!sku) errors.push({ field: "sku", message: "Informe o SKU do item." });
  else if (sku.length > SKU_MAX) errors.push({ field: "sku", message: `O SKU deve ter no máximo ${SKU_MAX} caracteres.` });

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Informe o nome do item." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `O nome deve ter no máximo ${NAME_MAX} caracteres.` });

  const unit = (input.unit ?? "").trim();
  if (!unit) errors.push({ field: "unit", message: "Informe a unidade (ex.: un, m, kg)." });
  else if (unit.length > UNIT_MAX) errors.push({ field: "unit", message: `A unidade deve ter no máximo ${UNIT_MAX} caracteres.` });

  if (input.minQuantity !== undefined && (!Number.isFinite(input.minQuantity) || input.minQuantity < 0)) {
    errors.push({ field: "minQuantity", message: "Estoque mínimo inválido (use um número ≥ 0)." });
  }
  if (input.maxQuantity !== undefined) {
    if (!Number.isFinite(input.maxQuantity) || input.maxQuantity < 0) {
      errors.push({ field: "maxQuantity", message: "Estoque máximo inválido (use um número ≥ 0)." });
    } else if (input.minQuantity !== undefined && Number.isFinite(input.minQuantity) && input.maxQuantity < input.minQuantity) {
      errors.push({ field: "maxQuantity", message: "O estoque máximo deve ser maior ou igual ao mínimo." });
    }
  }
  if (input.leadTimeDays !== undefined && (!Number.isInteger(input.leadTimeDays) || input.leadTimeDays < 0)) {
    errors.push({ field: "leadTimeDays", message: "Lead time inválido (use dias inteiros ≥ 0)." });
  }
  if (input.safetyStock !== undefined && (!Number.isFinite(input.safetyStock) || input.safetyStock < 0)) {
    errors.push({ field: "safetyStock", message: "Estoque de segurança inválido (use um número ≥ 0)." });
  }
  // Ω4C PR-08 — preços de compra/venda (Decimal(12,2)); só validados quando informados (opcionais).
  if (input.purchasePrice !== undefined && (!Number.isFinite(input.purchasePrice) || input.purchasePrice < 0)) {
    errors.push({ field: "purchasePrice", message: "Preço de compra inválido (use um valor em R$ ≥ 0)." });
  }
  if (input.salePrice !== undefined && (!Number.isFinite(input.salePrice) || input.salePrice < 0)) {
    errors.push({ field: "salePrice", message: "Preço de venda inválido (use um valor em R$ ≥ 0)." });
  }

  return errors;
}

// ── B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — monta o payload de create/update do item ────────────
// Quem NÃO vê a organização inteira (`costsVisible === false`) não envia `purchasePrice`/`salePrice`:
// o campo fica AUSENTE (nunca `null`), para que editar só o nome não vire 403 `cost_fields_forbidden`.
export function buildInventoryItemPayload(draft: InventoryItemDraft, costsVisible: boolean): InventoryItemCreatePayload {
  // Ω4C PR-08 — EQUIPAMENTO oculta/limpa Compra/Venda; PRODUTO aceita preços (null limpa).
  const isProduct = (draft.itemType ?? "product") === "product";
  const prices = costsVisible
    ? {
        purchasePrice: isProduct ? (draft.purchasePrice ?? null) : null,
        salePrice: isProduct ? (draft.salePrice ?? null) : null,
      }
    : {};

  return {
    sku: draft.sku,
    name: draft.name,
    unit: draft.unit,
    minQuantity: draft.minQuantity,
    maxQuantity: draft.maxQuantity,
    leadTimeDays: draft.leadTimeDays,
    safetyStock: draft.safetyStock,
    itemType: draft.itemType,
    isFuel: draft.isFuel,
    ...prices,
    description: draft.description ?? null,
  };
}

// ── Ω4C PR-08 — validação dos sub-modais de custódia (espelha o backend) ──────────────────────
// Quantidade SEMPRE positiva (magnitude); o backend aplica o sinal pelo tipo.

export function validateStockEntry(input: { quantidade?: number; unitCost?: number }): CustodyMovementFieldError[] {
  const errors: CustodyMovementFieldError[] = [];
  if (input.quantidade === undefined || !Number.isFinite(input.quantidade) || input.quantidade <= 0) {
    errors.push({ field: "quantidade", message: "Informe uma quantidade maior que zero." });
  }
  if (input.unitCost === undefined || !Number.isFinite(input.unitCost) || input.unitCost < 0) {
    errors.push({ field: "unitCost", message: "Entrada exige o custo unitário (R$) — ele atualiza o custo médio." });
  }
  return errors;
}

export function validateStockTransfer(input: {
  quantidade?: number;
  custodyType?: "professional" | "vehicle" | "";
  custodyOperatorProfileId?: string;
  custodyVehicleId?: string;
}): CustodyMovementFieldError[] {
  const errors: CustodyMovementFieldError[] = [];
  if (input.quantidade === undefined || !Number.isFinite(input.quantidade) || input.quantidade <= 0) {
    errors.push({ field: "quantidade", message: "Informe uma quantidade maior que zero." });
  }
  if (input.custodyType !== "professional" && input.custodyType !== "vehicle") {
    errors.push({ field: "custodyType", message: "Escolha a custódia: Profissional ou Viatura." });
  } else if (input.custodyType === "professional" && !input.custodyOperatorProfileId?.trim()) {
    errors.push({ field: "custodyOperatorProfileId", message: "Selecione o profissional." });
  } else if (input.custodyType === "vehicle" && !input.custodyVehicleId?.trim()) {
    errors.push({ field: "custodyVehicleId", message: "Selecione a viatura." });
  }
  return errors;
}

export function validateStockExit(input: {
  quantidade?: number;
  custodyType?: StockCustodyType | "";
  custodyOperatorProfileId?: string;
  custodyVehicleId?: string;
  unitCost?: number;
}): CustodyMovementFieldError[] {
  const errors: CustodyMovementFieldError[] = [];
  if (input.quantidade === undefined || !Number.isFinite(input.quantidade) || input.quantidade <= 0) {
    errors.push({ field: "quantidade", message: "Informe uma quantidade maior que zero." });
  }
  if (input.custodyType !== "base" && input.custodyType !== "professional" && input.custodyType !== "vehicle") {
    errors.push({ field: "custodyType", message: "Escolha a origem: Base, Profissional ou Viatura." });
  } else if (input.custodyType === "professional" && !input.custodyOperatorProfileId?.trim()) {
    errors.push({ field: "custodyOperatorProfileId", message: "Selecione o profissional de origem." });
  } else if (input.custodyType === "vehicle" && !input.custodyVehicleId?.trim()) {
    errors.push({ field: "custodyVehicleId", message: "Selecione a viatura de origem." });
  }
  if (input.unitCost !== undefined && (!Number.isFinite(input.unitCost) || input.unitCost < 0)) {
    errors.push({ field: "unitCost", message: "Custo unitário inválido (use um valor em R$ ≥ 0)." });
  }
  return errors;
}

// ── Ω4C PR-08 — interpretação dos erros de custódia/estorno (mensagens honestas) ──────────────
export type CustodyMovementSubmitFeedback = {
  readonly reason?: string;
  readonly field?: CustodyMovementFieldError["field"];
  readonly message: string;
};

const CUSTODY_MOVEMENT_REASON_FEEDBACK: Record<string, { field?: CustodyMovementFieldError["field"]; message: string }> = {
  invalid_custody: { field: "custodyType", message: "Custódia inválida. Base não aceita profissional/viatura; Profissional exige um profissional; Viatura exige uma viatura." },
  invalid_custody_reference: { field: "custodyType", message: "A custódia informada não pertence a esta organização. Selecione outro profissional ou viatura." },
  entrada_requires_unit_cost: { field: "unitCost", message: "Entrada exige o custo unitário (R$) — ele atualiza o custo médio do item." },
};

export function interpretCustodyMovementError(error: unknown, context: StockMovementErrorContext = {}): CustodyMovementSubmitFeedback {
  const status = readErrorStatus(error);
  const reason = readErrorReason(error) ?? (status === 409 ? "insufficient_balance" : undefined);

  if (reason === "insufficient_balance") {
    const saldoInfo =
      context.currentSaldo !== undefined && Number.isFinite(context.currentSaldo)
        ? ` Saldo disponível na custódia de origem: ${formatQuantity(context.currentSaldo, context.unit)}.`
        : "";
    return { reason, field: "quantidade", message: `Saldo insuficiente na custódia de origem para esta quantidade.${saldoInfo}` };
  }

  if (reason && CUSTODY_MOVEMENT_REASON_FEEDBACK[reason]) {
    return { reason, ...CUSTODY_MOVEMENT_REASON_FEEDBACK[reason] };
  }

  if (error instanceof Error && error.message) return { message: error.message };
  return { message: "Não foi possível registrar o movimento de custódia. Tente novamente." };
}

// Estorno: 409 movement_already_reversed → mensagem honesta do razão imutável.
export function interpretStockReverseError(error: unknown): { reason?: string; message: string } {
  const status = readErrorStatus(error);
  const reason = readErrorReason(error) ?? (status === 409 ? "movement_already_reversed" : undefined);

  if (reason === "movement_already_reversed") {
    return { reason, message: "Este movimento já foi estornado — o razão é imutável, não estorne duas vezes." };
  }
  if (reason === "insufficient_balance") {
    return { reason, message: "O estorno deixaria a custódia negativa (o saldo já saiu ou foi vinculado). Corrija com um novo movimento." };
  }
  if (status === 404) {
    return { message: "Movimento não encontrado — pode ter sido removido. Recarregue a lista." };
  }
  if (error instanceof Error && error.message) return { message: error.message };
  return { message: "Não foi possível estornar o movimento. Tente novamente." };
}

// ── Ω4C PR-08 — exibição do razão: pareia o par de transferência (transfer_group_id) numa linha ──
// Cada movimento vira uma "linha de razão"; um par LINK/UNLINK (2 legs, mesmo transfer_group_id)
// colapsa numa única linha Origem→Destino. Detecta estornos pelo `reversesMovementId`.
export type MovementLedgerRow = {
  readonly id: string; // id do movimento-alvo do estorno (o leg "to" no par)
  readonly type: StockMovementType;
  readonly transferGroupId: string | null;
  readonly fromCustodyType: StockCustodyType | null; // preenchido só em transferências
  readonly toCustodyType: StockCustodyType;
  readonly custodyOperatorProfileId: string | null;
  readonly custodyVehicleId: string | null;
  readonly quantidadeSinalizada: number; // magnitude com sinal do leg de destino (ou do movimento simples)
  readonly reason: string | null;
  readonly createdAt: string;
  readonly isReversal: boolean; // esta linha É um movimento compensatório (estorno de outro)
  readonly reversed: boolean; // esta linha JÁ foi estornada
};

export function buildMovementLedgerRows(movements: readonly StockMovement[]): MovementLedgerRow[] {
  // Conjunto de alvos já estornados (existe uma linha compensatória apontando para eles).
  const reversedTargets = new Set<string>();
  const reversedGroups = new Set<string>();
  for (const movement of movements) {
    if (movement.reversesMovementId) {
      reversedTargets.add(movement.reversesMovementId);
      if (movement.transferGroupId) reversedGroups.add(movement.transferGroupId);
    }
  }

  const rows: MovementLedgerRow[] = [];
  const consumedTransferGroups = new Set<string>();

  for (const movement of movements) {
    if ((movement.type === "link" || movement.type === "unlink") && movement.transferGroupId) {
      if (consumedTransferGroups.has(movement.transferGroupId)) continue;
      consumedTransferGroups.add(movement.transferGroupId);

      const legs = movements.filter((m) => m.transferGroupId === movement.transferGroupId);
      // Destino = a perna que NÃO é a base (o crédito na custódia alvo).
      const destination = legs.find((m) => m.custodyType !== "base") ?? movement;
      const origin = legs.find((m) => m.custodyType === "base");
      const isReversal = legs.some((m) => Boolean(m.reversesMovementId));
      const reversed = reversedGroups.has(movement.transferGroupId) && !isReversal;

      rows.push({
        id: destination.id,
        type: movement.type,
        transferGroupId: movement.transferGroupId,
        fromCustodyType: origin?.custodyType ?? "base",
        toCustodyType: destination.custodyType,
        custodyOperatorProfileId: destination.custodyOperatorProfileId,
        custodyVehicleId: destination.custodyVehicleId,
        quantidadeSinalizada: destination.quantidadeSinalizada,
        reason: destination.reason,
        createdAt: destination.createdAt,
        isReversal,
        reversed,
      });
      continue;
    }

    rows.push({
      id: movement.id,
      type: movement.type,
      transferGroupId: movement.transferGroupId,
      fromCustodyType: null,
      toCustodyType: movement.custodyType,
      custodyOperatorProfileId: movement.custodyOperatorProfileId,
      custodyVehicleId: movement.custodyVehicleId,
      quantidadeSinalizada: movement.quantidadeSinalizada,
      reason: movement.reason,
      createdAt: movement.createdAt,
      isReversal: Boolean(movement.reversesMovementId),
      reversed: reversedTargets.has(movement.id),
    });
  }

  return rows;
}

// ── Validação condicional do movimento por tipo ──────────────────────────────
// Quantidade é SEMPRE positiva no formulário; o sinal vem do tipo (e, no ajuste,
// da direção explícita) — ver buildStockMovementPayload.
export function validateStockMovement(input: StockMovementDraft): StockMovementFieldError[] {
  const errors: StockMovementFieldError[] = [];

  if (!input.type || !isStockMovementType(input.type)) errors.push({ field: "type", message: "Selecione o tipo do movimento." });
  if (!input.itemId?.trim()) errors.push({ field: "itemId", message: "Selecione o item." });

  if (input.quantidade === undefined || !Number.isFinite(input.quantidade)) {
    errors.push({ field: "quantidade", message: "Informe a quantidade." });
  } else if (input.quantidade <= 0) {
    errors.push({ field: "quantidade", message: "A quantidade deve ser maior que zero (o sinal vem do tipo)." });
  }

  if (input.type === "entrada") {
    if (input.unitCost === undefined || !Number.isFinite(input.unitCost)) {
      errors.push({ field: "unitCost", message: "Entrada exige o custo unitário (R$) — ele atualiza o custo médio." });
    } else if (input.unitCost < 0) {
      errors.push({ field: "unitCost", message: "Custo unitário inválido (use um valor em R$ ≥ 0)." });
    }
  } else if (input.unitCost !== undefined && (!Number.isFinite(input.unitCost) || input.unitCost < 0)) {
    errors.push({ field: "unitCost", message: "Custo unitário inválido (use um valor em R$ ≥ 0)." });
  }

  if (input.type === "consumo" && !input.workOrderId?.trim()) {
    errors.push({ field: "workOrderId", message: "Consumo exige a OS que consumiu o item." });
  }

  if (input.type === "ajuste") {
    if (input.ajusteDirection !== "entrada" && input.ajusteDirection !== "saida") {
      errors.push({ field: "ajusteDirection", message: "Selecione a direção do ajuste (entrada ou saída)." });
    }
    const reason = (input.reason ?? "").trim();
    if (!reason) errors.push({ field: "reason", message: "Ajuste exige um motivo." });
    else if (reason.length > REASON_MAX) errors.push({ field: "reason", message: `O motivo deve ter no máximo ${REASON_MAX} caracteres.` });
  }

  return errors;
}

// Sinal derivado do tipo: entrada credita (+); saída/consumo debitam (−);
// ajuste segue a direção explícita escolhida no formulário.
export function buildStockMovementPayload(draft: StockMovementDraft): StockMovementCreatePayload {
  const type = draft.type as StockMovementType;
  const quantidade = Math.abs(draft.quantidade ?? 0);
  const sign = type === "entrada" ? 1 : type === "ajuste" ? (draft.ajusteDirection === "entrada" ? 1 : -1) : -1;

  return {
    itemId: draft.itemId.trim(),
    type,
    quantidadeSinalizada: sign * quantidade,
    unitCost: draft.unitCost,
    workOrderId: draft.workOrderId?.trim() || undefined,
    vehicleId: draft.vehicleId?.trim() || undefined,
    reason: draft.reason?.trim() || undefined,
  };
}

// ── Interpretação dos erros de domínio ({error:{reason}}) ────────────────────
// A ApiError não expõe o corpo cru; quando o motivo não vier explícito, inferimos
// pelo status HTTP + contexto da operação (item × movimento).
export type InventoryItemSubmitFeedback = {
  readonly reason?: string;
  readonly field?: "sku";
  readonly message: string;
};

export function interpretInventoryItemSubmitError(error: unknown): InventoryItemSubmitFeedback {
  const reason = readErrorReason(error) ?? (readErrorStatus(error) === 409 ? "duplicate_sku" : undefined);

  if (reason === "duplicate_sku") {
    return { reason, field: "sku", message: "Já existe um item com este SKU nesta organização. Use outro SKU." };
  }

  if (error instanceof Error && error.message) return { message: error.message };
  return { message: "Não foi possível salvar o item. Tente novamente." };
}

export type StockMovementSubmitFeedback = {
  readonly reason?: string;
  readonly field?: "quantidade" | "unitCost" | "workOrderId" | "vehicleId" | "reason";
  readonly message: string;
};

export type StockMovementErrorContext = {
  // Saldo conhecido do item selecionado (da janela carregada) — entra na mensagem do 409.
  readonly currentSaldo?: number;
  readonly unit?: string;
};

const STOCK_MOVEMENT_REASON_FEEDBACK: Record<string, Omit<StockMovementSubmitFeedback, "reason">> = {
  consumo_requires_work_order: { field: "workOrderId", message: "Consumo exige uma OS vinculada. Selecione a OS que consumiu o item." },
  entrada_requires_unit_cost: { field: "unitCost", message: "Entrada exige o custo unitário (R$) — ele atualiza o custo médio do item." },
  ajuste_requires_reason: { field: "reason", message: "Ajuste exige um motivo. Descreva o motivo do ajuste." },
  invalid_work_order_reference: { field: "workOrderId", message: "OS inválida para esta organização. Selecione outra OS." },
  invalid_vehicle_reference: { field: "vehicleId", message: "Viatura inválida para esta organização. Selecione outra viatura ou deixe em branco." },
};

export function interpretStockMovementSubmitError(error: unknown, context: StockMovementErrorContext = {}): StockMovementSubmitFeedback {
  const status = readErrorStatus(error);
  const reason = readErrorReason(error) ?? (status === 409 ? "insufficient_balance" : undefined);

  // 409 insufficient_balance → mensagem sob a Quantidade, com o saldo atual conhecido.
  if (reason === "insufficient_balance") {
    const saldoInfo =
      context.currentSaldo !== undefined && Number.isFinite(context.currentSaldo)
        ? ` Saldo atual: ${formatQuantity(context.currentSaldo, context.unit)}.`
        : "";
    return { reason, field: "quantidade", message: `Saldo insuficiente para debitar esta quantidade.${saldoInfo}` };
  }

  if (reason && STOCK_MOVEMENT_REASON_FEEDBACK[reason]) {
    return { reason, ...STOCK_MOVEMENT_REASON_FEEDBACK[reason] };
  }

  if (error instanceof Error && error.message) return { message: error.message };
  return { message: "Não foi possível registrar o movimento. Tente novamente." };
}

// ── Totais/agregados das janelas carregadas (renderizam mesmo vazio) ─────────
export type InventoryTotals = {
  readonly activeItems: number;
  readonly belowMinItems: number;
  // F7b — itens que atingiram o ponto de pedido (precisam repor).
  readonly needsReorderItems: number;
  readonly movementsCount: number;
};

export function computeInventoryTotals(items: readonly InventoryItem[], movements: readonly StockMovement[]): InventoryTotals {
  let activeItems = 0;
  let belowMinItems = 0;
  let needsReorderItems = 0;
  for (const item of items) {
    if (item.isActive) activeItems += 1;
    if (item.belowMin) belowMinItems += 1;
    if (item.needsReorder) needsReorderItems += 1;
  }
  return { activeItems, belowMinItems, needsReorderItems, movementsCount: movements.length };
}

// Movimentações do item nos últimos 30 dias (stat do detalhe).
export function countMovements30d(movements: readonly StockMovement[], reference: Date = new Date()): number {
  const cutoff = reference.getTime() - 30 * 24 * 60 * 60 * 1000;
  return movements.filter((movement) => {
    const time = Date.parse(movement.createdAt);
    return Number.isFinite(time) && time >= cutoff && time <= reference.getTime() + 60_000;
  }).length;
}

// ── Formatação pt-BR ─────────────────────────────────────────────────────────
export function formatQuantity(value: number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const formatted = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

// Quantidade sinalizada SEMPRE com sinal textual (+ credita / − debita).
export function formatSignedQuantity(value: number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const formatted = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2, signDisplay: "always" }).format(value);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function formatValor(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return formatBRL(value);
}

export function formatMovementDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

// pt-BR: remove separador de milhar (ponto antes de 3 dígitos) e usa vírgula como decimal.
export function parsePtBrNumber(value: string | null | undefined): number | undefined {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

// ── Helpers de leitura defensiva (snake_case/camelCase → DTO) ────────────────
function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): InventoryPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readErrorReason(error: unknown): string | undefined {
  if (error && typeof error === "object") {
    const direct = (error as { reason?: unknown }).reason;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const nested = readRecord((error as { error?: unknown }).error);
    const nestedReason = nested?.reason;
    if (typeof nestedReason === "string" && nestedReason.trim()) return nestedReason.trim();
  }
  return undefined;
}

function readErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNullableString(input: Record<string, unknown>, keys: readonly string[]): string | null {
  return readString(input, keys) ?? null;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readNullableNumber(input: Record<string, unknown>, keys: readonly string[]): number | null {
  return readNumber(input, keys) ?? null;
}

function readBoolean(input: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
