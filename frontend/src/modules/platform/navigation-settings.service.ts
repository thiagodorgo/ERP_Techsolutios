import { apiData } from "../../services/api/client";

export type AppMapMode = "off" | "open" | "aws";
export type AppMapGroup = { id: string; name: string; mode: AppMapMode; effective_mode: AppMapMode; version: number; updated_at: string | null; updated_by: string | null; reason: string | null };
export type AppMapOption = { mode: AppMapMode; label: string; enabled: boolean; reason: string | null; effect: string; usage: string };
export type AppMapSettings = { groups: AppMapGroup[]; options: AppMapOption[] };
export function canManageAppMap(backendRoles: readonly string[], permissions: readonly string[]) {
  return backendRoles.includes("platform_admin") && permissions.includes("platform:modules:manage");
}
export function canOpenAppMapSettings(backendRoles: readonly string[], permissions: readonly string[]) {
  return canManageAppMap(backendRoles, permissions) && permissions.includes("platform:health:read");
}
export function getAppMapSettings(signal?: AbortSignal) { return apiData<AppMapSettings>("/platform/mobile-navigation", { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) }); }
export function changeAppMapSettings(groupId: string, mode: AppMapMode, version: number, reason: string) {
  return apiData<AppMapGroup>(`/platform/mobile-navigation/${encodeURIComponent(groupId)}`, { method: "PUT", body: { mode, version, reason }, signal: AbortSignal.timeout(15_000) });
}
