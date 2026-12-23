import { parseChassis, parseRenavam, nullableString, nullableYear } from "../../impound/impound.validators.js";
import type { VehicleFillPlan, VehicleProcessSnapshot, VehicleRegistryVehicle, VehicleRegistryVehicleResult } from "./external-vehicle-lookup.types.js";

const FICHA_FIELDS = ["vehicleBrand", "vehicleModel", "vehicleColor", "vehicleYear", "vehicleChassis", "vehicleRenavam"] as const;
const IDENTIFIER_FIELDS = new Set<string>(["vehicleChassis", "vehicleRenavam"]);
type FichaField = typeof FICHA_FIELDS[number];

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
  const restrictions = (result.restrictions ?? []).slice(0, 50).map((r) => ({
    code: r.code,
  }));
  return {
    vehicle: pickVehicleFields(result.vehicle),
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
  const result: Record<FichaField, string | number | null> = {
    vehicleBrand: current.vehicleBrand, vehicleModel: current.vehicleModel,
    vehicleColor: current.vehicleColor, vehicleYear: current.vehicleYear,
    vehicleChassis: current.vehicleChassis, vehicleRenavam: current.vehicleRenavam,
  };
  for (const field of FICHA_FIELDS) {
    if (current.vehicleUnidentified && IDENTIFIER_FIELDS.has(field)) continue;
    if (!isBlankFichaValue(current[field])) continue;
    const value = normalized[field];
    if (value === null) continue;
    result[field] = value;
    fields.push(field);
  }
  return { ...result, fields } as VehicleFillPlan;
}

function normalizeProviderVehicle(vehicle: VehicleRegistryVehicle): Record<FichaField, string | number | null> {
  return {
    vehicleBrand: safeNormalize(() => nullableString(vehicle.brand, 80)),
    vehicleModel: safeNormalize(() => nullableString(vehicle.model, 80)),
    vehicleColor: safeNormalize(() => nullableString(vehicle.color, 40)),
    vehicleYear: safeNormalize(() => nullableYear(vehicle.year)),
    vehicleChassis: safeNormalize(() => parseChassis(vehicle.chassis)),
    vehicleRenavam: parseRenavamSafely(vehicle),
  };
}

function parseRenavamSafely(vehicle: VehicleRegistryVehicle): string | null {
  try {
    const normalized = {
      renavam: parseRenavam(vehicle.renavam),
    };
    return normalized.renavam ?? null;
  } catch { return null; }
}

function safeNormalize<T>(parse: () => T | null | undefined): T | null {
  try { return parse() ?? null; } catch { return null; }
}

function isBlankFichaValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}
