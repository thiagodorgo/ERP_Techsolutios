import type { VehicleRegistryLookupResult, VehicleRegistryProvider } from "./external-lookup.types.js";

/** Fail-closed até o B-LEG-M01-13 fornecer o contrato HTTP real do provedor compartilhado. */
export class PendingVehicleRegistryProvider implements VehicleRegistryProvider {
  readonly ready = false;
  readonly source = "vehicle_registry_pending_m01_13";
  readonly unitCost = "0";
  readonly currency = "BRL";
  async lookupOwnerByPlate(_plate: string): Promise<VehicleRegistryLookupResult> {
    throw new Error("vehicle_registry_provider_pending_m01_13");
  }
}
