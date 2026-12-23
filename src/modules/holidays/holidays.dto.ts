import type { HolidayDate, ListHolidayResult } from "./holidays.types.js";
import { HOLIDAY_SCOPE_LABELS } from "./holidays.types.js";

// NUNCA expor tenant_id nem campos de autoria no payload público (allowlist §2 item 8).
export function toHolidayDto(item: HolidayDate) {
  return {
    id: item.id,
    month: item.month,
    day: item.day,
    name: item.name,
    scope: item.scope,
    scopeLabel: HOLIDAY_SCOPE_LABELS[item.scope],
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toHolidayListDto(result: ListHolidayResult) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      month: item.month,
      day: item.day,
      name: item.name,
      scope: item.scope,
      scopeLabel: HOLIDAY_SCOPE_LABELS[item.scope],
      isActive: item.isActive,
      createdAt: item.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}