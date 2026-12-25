import type { TowDriver, ListTowDriverResult, TowDriverMeInfo } from "./tow-driver.types.js";

export function toTowDriverDto(driver: TowDriver) {
  return {
    id: driver.id,
    fullName: driver.fullName ?? null,
    userId: driver.userId ?? null,
    supplierId: driver.supplierId ?? null,
    branchId: driver.branchId ?? null,
    yardId: driver.yardId ?? null,
    usualVehicleId: driver.usualVehicleId ?? null,
    isActive: driver.isActive,
    createdBy: driver.createdBy ?? null,
    updatedBy: driver.updatedBy ?? null,
    createdAt: driver.createdAt.toISOString(),
    updatedAt: driver.updatedAt.toISOString(),
  };
}

export function toTowDriverListDto(result: ListTowDriverResult) {
  return {
    items: result.items.map((driver) => ({
      id: driver.id,
      fullName: driver.fullName ?? null,
      userId: driver.userId ?? null,
      supplierId: driver.supplierId ?? null,
      yardId: driver.yardId ?? null,
      isActive: driver.isActive,
      createdAt: driver.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

export function toTowDriverMeDto(info: TowDriverMeInfo) {
  return {
    id: info.id,
    supplierId: info.supplierId ?? null,
    fullName: info.fullName ?? null,
    usualVehicleId: info.usualVehicleId ?? null,
  };
}
