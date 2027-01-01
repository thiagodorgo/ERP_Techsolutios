import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { OperationsMapApiContext } from "./operations-map.types";
import { listDispatchesFromApi } from "../dispatches/dispatches.service";
import type { DispatchListItem } from "../dispatches/dispatches.types";
import { readAllPages } from "../../../services/api/read-all-pages";

export type OperationalVehiclePosition = {
  readonly vehicleId: string; readonly plate: string; readonly model: string; readonly type: string | null;
  readonly latitude: number; readonly longitude: number; readonly recordedAt: string;
  readonly technician: { readonly userId: string; readonly name: string } | null;
};
export type VehiclePositionLayer = { readonly enabled: boolean; readonly items: OperationalVehiclePosition[]; readonly error?: string };

export type AllocationVehicle = { readonly id: string; readonly plate: string; readonly model: string; readonly type?: string | null;
  readonly holder: { readonly operatorUserId: string; readonly name: string } | { readonly hidden: true } | null };
export type VehicleResponsibilityPeriod = { readonly id: string; readonly source: string; readonly startedAt: string; readonly endedAt: string | null;
  readonly holder: { readonly name: string } | { readonly hidden: true } | { readonly unknown: true } };

export function vehiclePositionIsStale(position: Pick<OperationalVehiclePosition, "recordedAt">, now = Date.now()): boolean {
  return now - Date.parse(position.recordedAt) > 30 * 60_000;
}

export async function getOpenVehicleCalls(context: OperationsMapApiContext, signal?: AbortSignal): Promise<{ items: DispatchListItem[]; error?: string }> {
  if (isMockMode() || !context.permissions?.includes("field_dispatch:read") || !context.permissions.includes("field_dispatch:create")) return { items: [] };
  const requestContext = { ...context, signal };
  const result = await readAllPages(page => listDispatchesFromApi(requestContext, {}, { enrich: false, pagination: page }));
  if (result.source !== "api") return { items: [], error: "Não foi possível conferir os chamados em andamento." };
  return { items: result.items.filter(item => Boolean(item.towVehicleId) && ["assigned", "reassigned", "accepted", "on_route", "arrived", "in_service"].includes(item.status)) };
}

export async function listAllocationVehicles(context: OperationsMapApiContext, signal?: AbortSignal): Promise<AllocationVehicle[]> {
  if (isMockMode()) return [];
  const result = await apiRequest<{ items?: AllocationVehicle[] } | null>("/operations/vehicle-assignments", { ...context, signal });
  // Resposta sem lista é falha, nunca "nenhuma viatura": a tela mostra o erro e deixa tentar de novo.
  if (!Array.isArray(result?.items)) throw new Error("vehicle_assignments_contract");
  return result.items;
}
export async function fixVehicle(context: OperationsMapApiContext, vehicleId: string, operatorUserId: string, replace: boolean): Promise<void> {
  await apiRequest(`/operations/vehicle-assignments/${encodeURIComponent(vehicleId)}`, { ...context, method: "PUT", body: { operatorUserId, replace } });
}
export async function releaseVehicle(context: OperationsMapApiContext, vehicleId: string): Promise<void> {
  await apiRequest(`/operations/vehicle-assignments/${encodeURIComponent(vehicleId)}`, { ...context, method: "DELETE" });
}
export async function getVehicleResponsibility(context: OperationsMapApiContext, vehicleId: string, signal?: AbortSignal): Promise<VehicleResponsibilityPeriod[]> {
  const result = await apiRequest<{ items: VehicleResponsibilityPeriod[] }>(`/operations/vehicle-assignments/${encodeURIComponent(vehicleId)}/history`, { ...context, signal });
  return result.items;
}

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
