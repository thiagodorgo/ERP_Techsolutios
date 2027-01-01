export type NavigationMode = "off" | "open" | "aws";
export type NavigationActor = { readonly tenantId: string; readonly userId: string; readonly roles: readonly string[]; readonly permissions: readonly string[] };
/** Só o que a configuração da plataforma confere: o papel. A permissão já foi cobrada na rota. */
export type NavigationAdminActor = { readonly userId?: string; readonly roles: readonly string[] };
export type NavPoint = readonly [longitude: number, latitude: number];
export const NAV_STEP_TYPES = ["depart", "continue", "turn", "keep", "ramp", "enter_highway", "exit_highway", "roundabout_enter", "roundabout_exit", "u_turn", "arrive", "other"] as const;
export type NavStepType = typeof NAV_STEP_TYPES[number];
export type NavModifier = "left" | "right" | "slight_left" | "slight_right" | "sharp_left" | "sharp_right" | "straight";
export type NavigationStep = {
  index: number; type: NavStepType; modifier: NavModifier | null; road_name: string | null;
  exit_number: number | null; distance_meters: number; duration_seconds: number; geometry_offset: number;
};
export type NavigationRoute = {
  route_id: string; distance_meters: number; duration_seconds: number; geometry: readonly NavPoint[];
  steps: readonly NavigationStep[]; attribution: string;
};
export class NavigationError extends Error {
  readonly code = "NAVIGATION_ERROR";
  constructor(readonly statusCode: number, readonly reason: string, message = "Não foi possível concluir a navegação.") { super(message); }
}
export function point(value: unknown): NavPoint {
  if (!Array.isArray(value) || value.length < 2 || typeof value[0] !== "number" || typeof value[1] !== "number" || !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || Math.abs(value[0]) > 180 || Math.abs(value[1]) > 90) throw new NavigationError(503, "navigation_unavailable");
  return [value[0], value[1]];
}
