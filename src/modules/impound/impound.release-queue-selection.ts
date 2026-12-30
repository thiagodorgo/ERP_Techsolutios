import { maskName } from "../parties/party.dto.js";
import type { ImpoundProcess, ImpoundStatus } from "./impound.types.js";

export function releaseQueueStatuses(includeEligible: boolean): ImpoundStatus[] {
  return includeEligible
    ? ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", "ACTIVE_CUSTODY"]
    : ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR"];
}

type SearchableVehicle = {
  readonly [Key in "vehiclePlate" | "vehicleBrand" | "vehicleModel" | "vehicleColor" | "ownerName" | "removalDocumentNumber" | "originAuthority"]?: ImpoundProcess[Key] | null;
};

export function releaseQueueOwnerName(name: string | null | undefined, personalDataRead: boolean): string {
  return (personalDataRead ? name : maskName(name ?? undefined)) ?? "";
}

export function matchesReleaseQueueSearch(vehicle: SearchableVehicle, search: string, personalDataRead: boolean): boolean {
  return [
    vehicle.vehiclePlate,
    vehicle.vehicleBrand,
    vehicle.vehicleModel,
    vehicle.vehicleColor,
    releaseQueueOwnerName(vehicle.ownerName, personalDataRead),
    vehicle.removalDocumentNumber,
    vehicle.originAuthority,
  ].join(" ").toLowerCase().includes(search);
}

export function compareReleaseQueueOwners(a: string, b: string, descending: boolean): number {
  if (!a || !b) return Number(!a) - Number(!b);
  return a.localeCompare(b, "pt-BR", { sensitivity: "base" }) * (descending ? -1 : 1);
}
