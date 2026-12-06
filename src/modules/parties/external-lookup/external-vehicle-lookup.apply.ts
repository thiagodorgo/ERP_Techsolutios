import { parseChassis, parseRenavam, nullableString, nullableYear } from "../../impound/impound.validators.js";
import type { VehicleFillPlan, VehicleProcessSnapshot, VehicleRegistryVehicle, VehicleRegistryVehicleResult, VehicleRegistryRestriction } from "./external-vehicle-lookup.types.js";

// ---- Keys allowed in vehicle_result (allowlist) ----

const ALLOWED_VEHICLE_KEYS = new Set(["brand", "model", "color", "year", "chassis", "renavam"]);

export function pickVehicleFields(raw: VehicleRegistryVehicle): VehicleRegistryVehicle {
  return {
    brand: raw.brand ?? null,
    model: raw.model ?? null,
    color: raw.color ?? null,
    year: raw.year ?? null,
    chassis: raw.chassis ?? null,
    renavam: raw.renavam ?? null,
  };
}

export function buildVehicleResultJson(
  result: VehicleRegistryVehicleResult,
  filledFields: readonly string[],
): Record<string, unknown> {
  if (result.status !== "FOUND") {
    return {};
  }
  const picked = pickVehicleFields(result.vehicle);
  const allowed: Record<string, unknown> = {};
  for (const key of ALLOWED_VEHICLE_KEYS) {
    if (key in picked) {
      allowed[key] = (picked as Record<string, unknown>)[key];
    }
  }
  const restrictions = (result.restrictions ?? []).slice(0, 50).map((r) => ({
    code: r.code,
    ...(r.description ? { description: r.description } : {}),
    ...(r.observedAt ? { observedAt: r.observedAt.toISOString() } : {}),
  }));
  return {
    vehicle: allowed,
    restrictions,
    observedAt: result.observedAt?.toISOString() ?? null,
    filledFields,
  };
}

export function planVehicleFill(
  current: VehicleProcessSnapshot,
  vehicle: VehicleRegistryVehicle,
): VehicleFillPlan {
  const normalized = normalizeProviderVehicle(vehicle);
  const fields: string[] = [];

  // Only fill empty fields (null or whitespace)
  const vehicleBrand = fillIfBlank(current.vehicleBrand, normalized.brand, "vehicleBrand", fields);
  const vehicleModel = fillIfBlank(current.vehicleModel, normalized.model, "vehicleModel", fields);
  const vehicleColor = fillIfBlank(current.vehicleColor, normalized.color, "vehicleColor", fields);
  const vehicleYear = isBlank(current.vehicleYear) && normalized.year !== null ? (fields.push("vehicleYear"), normalized.year) : (current.vehicleYear ?? null);

  // Chassis and renavam only when vehicle is identified
  let vehicleChassis: string | null = null;
  let vehicleRenavam: string | null = null;
  if (!current.vehicleUnidentified) {
    vehicleChassis = fillIfBlank(current.vehicleChassis, normalized.chassis, "vehicleChassis", fields);
    vehicleRenavam = fillIfBlank(current.vehicleRenavam, normalized.renavam, "vehicleRenavam", fields);
  }

  return {
    vehicleBrand,
    vehicleModel,
    vehicleColor,
    vehicleYear,
    vehicleChassis,
    vehicleRenavam,
    fields,
  };
}

function normalizeProviderVehicle(vehicle: VehicleRegistryVehicle): {
  brand: string | null;
  model: string | null;
  color: string | null;
  year: number | null;
  chassis: string | null;
  renavam: string | null;
} {
  return {
    brand: nullableString(vehicle.brand, 80) ?? null,
    model: nullableString(vehicle.model, 80) ?? null,
    color: nullableString(vehicle.color, 40) ?? null,
    year: typeof vehicle.year === "number" ? vehicle.year : null,
    chassis: parseChassis(vehicle.chassis) ?? null,
    renavam: parseRenavam(vehicle.renavam) ?? null,
  };
}

function fillIfBlank(
  currentValue: unknown,
  newValue: string | number | null,
  fieldName: string,
  fields: string[],
): string | null {
  if (isBlank(currentValue) && newValue !== null && newValue !== undefined) {
    fields.push(fieldName);
    return String(newValue);
  }
  return typeof currentValue === "string" ? currentValue : null;
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}
