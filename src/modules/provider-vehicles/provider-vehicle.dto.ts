import { authorizationUntilIso } from "./provider-vehicle-authorization-day.js";
import { authorizationStatusOf, isAuthorizationUntilInRange } from "./provider-vehicle.types.js";
import type { ProviderVehicle, ListProviderVehicleResult } from "./provider-vehicle.types.js";

// A situação da validade é calculada no relógio de quem monta a resposta (o do serviço), no fuso de negócio.
// `authorizedUntil` sai como o fim do dia da validade com o fuso explícito; os 10 primeiros caracteres são o dia.
function authorizationFields(vehicle: ProviderVehicle, now: Date) {
  return {
    authorizedUntil: vehicle.authorizedUntil && isAuthorizationUntilInRange(vehicle.authorizedUntil) ? authorizationUntilIso(vehicle.authorizedUntil) : null,
    authorizationStatus: authorizationStatusOf(vehicle.authorizedUntil, now),
  };
}

export function toProviderVehicleDto(vehicle: ProviderVehicle, now: Date) {
  return {
    id: vehicle.id,
    plate: vehicle.plate,
    kind: vehicle.kind,
    brand: vehicle.brand ?? null,
    model: vehicle.model ?? null,
    trailerPlate: vehicle.trailerPlate ?? null,
    supplierId: vehicle.supplierId ?? null,
    transporterPartyId: vehicle.transporterPartyId ?? null,
    branchId: vehicle.branchId ?? null,
    yardId: vehicle.yardId ?? null,
    isActive: vehicle.isActive,
    ...authorizationFields(vehicle, now),
    createdBy: vehicle.createdBy ?? null,
    updatedBy: vehicle.updatedBy ?? null,
    createdAt: vehicle.createdAt.toISOString(),
    updatedAt: vehicle.updatedAt.toISOString(),
  };
}

export function toProviderVehicleListDto(result: ListProviderVehicleResult, now: Date) {
  return {
    items: result.items.map((vehicle) => ({
      id: vehicle.id,
      plate: vehicle.plate,
      kind: vehicle.kind,
      brand: vehicle.brand ?? null,
      model: vehicle.model ?? null,
      trailerPlate: vehicle.trailerPlate ?? null,
      supplierId: vehicle.supplierId ?? null,
      transporterPartyId: vehicle.transporterPartyId ?? null,
      yardId: vehicle.yardId ?? null,
      isActive: vehicle.isActive,
      ...authorizationFields(vehicle, now),
      createdAt: vehicle.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
