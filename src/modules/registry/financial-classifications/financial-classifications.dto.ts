import type {
  ClassificationSuggestion,
  ClassificationUsageReport,
  CostCenter,
  FinancialCategory,
  ListCostCenterResult,
  ListFinancialCategoryResult,
} from "./financial-classifications.types.js";
import { FINANCIAL_CATEGORY_KIND_LABELS } from "./financial-classifications.types.js";

export function toCostCenterDto(item: CostCenter) {
  return {
    id: item.id,
    name: item.name,
    description: item.description ?? null,
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toCostCenterListDto(result: ListCostCenterResult) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description ?? null,
      isActive: item.isActive,
      createdAt: item.createdAt.toISOString(),
    })),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}

export function toFinancialCategoryDto(item: FinancialCategory) {
  return {
    id: item.id,
    kind: item.kind,
    kindLabel: FINANCIAL_CATEGORY_KIND_LABELS[item.kind],
    name: item.name,
    description: item.description ?? null,
    isActive: item.isActive,
    isGlobal: item.tenantId === undefined,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toFinancialCategoryListDto(result: ListFinancialCategoryResult) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      kindLabel: FINANCIAL_CATEGORY_KIND_LABELS[item.kind],
      name: item.name,
      description: item.description ?? null,
      isActive: item.isActive,
      isGlobal: item.tenantId === undefined,
      createdAt: item.createdAt.toISOString(),
    })),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}

// B-LEG-M12-08b-a — allowlist da leitura agregada: ids, nome, situação, se é comum, contagem, centavos
// inteiros, data em ISO e a série. Sem organização, sem documento, sem dado de pessoa.
export function toClassificationUsageReportDto(report: ClassificationUsageReport) {
  return {
    months: [...report.months],
    items: report.items.map((item) => ({
      id: item.id,
      name: item.name,
      isActive: item.isActive,
      isGlobal: item.isGlobal,
      openTitleCount: item.openTitleCount,
      openAmountCents: item.openAmountCents,
      lastUsedAt: item.lastUsedAt?.toISOString() ?? null,
      usedLast90Days: item.usedLast90Days,
      monthlySeries: item.monthlySeries.map((point) => ({ month: point.month, openAmountCents: point.openAmountCents })),
      averageOpenAmountCents: item.averageOpenAmountCents,
    })),
  };
}

// B-LEG-M12-08b-a — a sugestão devolve só id e nome das classificações; nada da parte consultada.
export function toClassificationSuggestionDto(suggestion: ClassificationSuggestion) {
  return {
    costCenter: suggestion.costCenter ? { id: suggestion.costCenter.id, name: suggestion.costCenter.name } : null,
    originCategory: suggestion.originCategory ? { id: suggestion.originCategory.id, name: suggestion.originCategory.name } : null,
  };
}