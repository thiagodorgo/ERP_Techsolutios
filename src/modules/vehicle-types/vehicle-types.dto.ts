import type { VehicleType, ListVehicleTypeResult } from "./vehicle-types.types.js";
import { VEHICLE_CATEGORY_LABELS } from "./vehicle-types.types.js";

export function toVehicleTypeDto(item: VehicleType) {
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    categoryLabel: VEHICLE_CATEGORY_LABELS[item.category],
    description: item.description ?? null,
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toVehicleTypeListDto(result: ListVehicleTypeResult) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      categoryLabel: VEHICLE_CATEGORY_LABELS[item.category],
      description: item.description ?? null,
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