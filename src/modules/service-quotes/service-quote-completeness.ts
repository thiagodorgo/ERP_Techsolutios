import type { QuoteCompletenessInput } from "./service-quote.types.js";

export const QUOTE_REQUIRED_FIELDS = ["vehicle_plate", "vehicle_model", "vehicle_color", "owner_name", "yard_id", "origin", "destination"] as const;
export type QuoteMissingField = (typeof QUOTE_REQUIRED_FIELDS)[number] | "is_vehicle";

function hasRealPlace(address?: string, latitude?: number, longitude?: number): boolean {
  return Boolean(address?.trim()) || (
    latitude !== undefined && longitude !== undefined &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 &&
    (latitude !== 0 || longitude !== 0)
  );
}

export function missingQuoteFields(quote: QuoteCompletenessInput, isVehicle = true): QuoteMissingField[] {
  const present = [
    !isVehicle || Boolean(quote.vehiclePlate?.trim()),
    !isVehicle || Boolean(quote.vehicleModel?.trim()),
    !isVehicle || Boolean(quote.vehicleColor?.trim()),
    Boolean(quote.ownerName?.trim()),
    Boolean(quote.yardId),
    hasRealPlace(quote.serviceAddress, quote.serviceLatitude, quote.serviceLongitude),
    hasRealPlace(quote.destinationAddress, quote.destinationLatitude, quote.destinationLongitude),
  ];
  return QUOTE_REQUIRED_FIELDS.filter((_, index) => !present[index]);
}
