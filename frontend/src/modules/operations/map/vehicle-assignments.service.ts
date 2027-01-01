import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { OperationsMapApiContext } from "./operations-map.types";

export type OperationalVehiclePosition = {
  readonly vehicleId: string; readonly plate: string; readonly model: string; readonly type: string | null;
  readonly latitude: number; readonly longitude: number; readonly recordedAt: string;
  readonly technician: { readonly userId: string; readonly name: string } | null;
};
export type VehiclePositionLayer = { readonly enabled: boolean; readonly items: OperationalVehiclePosition[]; readonly error?: string };

export function adaptVehiclePositionLayer(raw: unknown): VehiclePositionLayer {
  if (!raw || typeof raw !== "object" || !("enabled" in raw) || raw.enabled !== true || !("items" in raw) || !Array.isArray(raw.items)) return { enabled: false, items: [] };
  const items: OperationalVehiclePosition[] = [];
  for (const item of raw.items as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.vehicleId !== "string" || typeof row.plate !== "string" || typeof row.model !== "string"
      || typeof row.latitude !== "number" || !Number.isFinite(row.latitude) || Math.abs(row.latitude) > 90
      || typeof row.longitude !== "number" || !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180
      || typeof row.recordedAt !== "string" || !Number.isFinite(Date.parse(row.recordedAt))) continue;
    const tech = row.technician && typeof row.technician === "object" ? row.technician as Record<string, unknown> : null;
    items.push({ vehicleId: row.vehicleId, plate: row.plate, model: row.model, type: typeof row.type === "string" ? row.type : null,
      latitude: row.latitude, longitude: row.longitude, recordedAt: row.recordedAt,
      technician: tech && typeof tech.userId === "string" && typeof tech.name === "string" ? { userId: tech.userId, name: tech.name } : null });
  }
  return { enabled: true, items };
}

export async function getOperationalVehiclePositions(context: OperationsMapApiContext, signal?: AbortSignal): Promise<VehiclePositionLayer> {
  if (isMockMode() || !context.permissions?.includes("field_location:read")) return { enabled: false, items: [] };
  try { return adaptVehiclePositionLayer(await apiRequest<unknown>("/operations/vehicle-positions", { ...context, signal })); }
  catch { return { enabled: false, items: [], error: "Não foi possível atualizar a posição dos veículos." }; }
}
