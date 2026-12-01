import type { ListYardPriceSheetResult, YardPriceSheet, YardPriceSheetItem } from "./yard-price-sheet.types.js";

const PRICING_MODE_LABELS: Record<string, string> = {
  VALUE: "Valor",
  PERCENT: "Percentual",
};

// §allowlist: tenant_id NUNCA é exposto.
export function toYardPriceSheetDto(sheet: YardPriceSheet) {
  return {
    id: sheet.id,
    yardId: sheet.yardId,
    vehicleCategory: sheet.vehicleCategory,
    createdBy: sheet.createdBy ?? null,
    updatedBy: sheet.updatedBy ?? null,
    createdAt: sheet.createdAt.toISOString(),
    updatedAt: sheet.updatedAt.toISOString(),
  };
}

export function toYardPriceSheetListDto(result: ListYardPriceSheetResult) {
  return {
    items: result.items.map(toYardPriceSheetDto),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}

export function toYardPriceSheetItemDto(item: YardPriceSheetItem) {
  return {
    id: item.id,
    yardPriceSheetId: item.yardPriceSheetId,
    name: item.name,
    pricingMode: item.pricingMode,
    pricingModeLabel: PRICING_MODE_LABELS[item.pricingMode] ?? item.pricingMode,
    value: item.value,
    createdBy: item.createdBy ?? null,
    updatedBy: item.updatedBy ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toYardPriceSheetItemListDto(items: readonly YardPriceSheetItem[]) {
  return { items: items.map(toYardPriceSheetItemDto) };
}