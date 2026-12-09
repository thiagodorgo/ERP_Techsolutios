import type { ProviderVehicle, ListProviderVehicleResult } from "./provider-vehicle.types.js";

export function toProviderVehicleDto(vehicle: ProviderVehicle) {
  return {
    id: vehicle.id,
    plate: vehicle.plate,
    kind: vehicle.kind,
    supplierId: vehicle.supplierId ?? null,
    branchId: vehicle.branchId ?? null,
    isActive: vehicle.isActive,
    authorizedUntil: vehicle.authorizedUntil?.toISOString() ?? null,
    createdBy: vehicle.createdBy ?? null,
    updatedBy: vehicle.updatedBy ?? null,
    createdAt: vehicle.createdAt.toISOString(),
    updatedAt: vehicle.updatedAt.toISOString(),
  };
}

export function toProviderVehicleListDto(result: ListProviderVehicleResult) {
  return {
    items: result.items.map((vehicle) => ({
      id: vehicle.id,
      plate: vehicle.plate,
      kind: vehicle.kind,
      supplierId: vehicle.supplierId ?? null,
      isActive: vehicle.isActive,
      createdAt: vehicle.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
