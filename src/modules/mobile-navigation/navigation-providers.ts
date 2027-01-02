import { randomUUID } from "node:crypto";
import { createLogger } from "../../infra/logging/logger.js";
import type { NavigationConfig } from "./navigation-settings.js";
import { NavigationError, point, type NavigationRoute, type NavigationStep, type NavModifier, type NavPoint, type NavStepType } from "./navigation.types.js";

type JsonObject = Record<string, unknown>;
function obj(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NavigationError(503, "navigation_unavailable");
  return value as JsonObject;
}
function array(value: unknown, max = 100_000): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new NavigationError(503, "navigation_unavailable");
  return value;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new NavigationError(503, "navigation_unavailable");
  return value;
}
function offset(value: unknown, length: number): number {
  const n = number(value);
  if (!Number.isInteger(n) || n >= length) throw new NavigationError(503, "navigation_unavailable");
  return n;
}
function name(value: unknown): string | null { return typeof value === "string" ? value.slice(0, 250) : null; }
// RoundaboutPass é a rotatória atravessada num passo só. Vira `roundabout_enter`, que o app instalado já fala ("Entre na
// rotatória"). Não vira `turn`: "Vire à esquerda" mandaria contra o sentido da rotatória.
const awsTypes: Record<string, NavStepType> = { Depart: "depart", Arrive: "arrive", Continue: "continue", ContinueHighway: "continue", Turn: "turn", Keep: "keep", Ramp: "ramp", EnterHighway: "enter_highway", Exit: "exit_highway", RoundaboutEnter: "roundabout_enter", RoundaboutExit: "roundabout_exit", RoundaboutPass: "roundabout_enter", UTurn: "u_turn" };
function awsModifier(details: unknown): NavModifier | null {
  if (!details || typeof details !== "object") return null;
  const d = obj(details);
  if (d.SteeringDirection === "Straight") return "straight";
  const side = d.SteeringDirection === "Left" ? "left" : d.SteeringDirection === "Right" ? "right" : null;
  if (!side) return null;
  return d.TurnIntensity === "Slight" ? `slight_${side}` : d.TurnIntensity === "Sharp" ? `sharp_${side}` : side;
}
function localized(value: unknown): string | null {
  if (!Array.isArray(value) || !value.length) return null;
  return name(obj(value[0]).Value);
}
/**
 * Códigos dos avisos da AWS, sem repetir e SEM o resto do aviso (os detalhes podem trazer lugar). A documentação
 * (RouteVehicleNotice, lida em 02/01/2027) não classifica código nenhum como rota proibida; só manda avaliar os de
 * impacto alto. Por isso eles vão ao log e não recusam a rota.
 */
export function awsNoticeCodes(raw: unknown): string[] {
  const field = (value: unknown, key: string): unknown => value && typeof value === "object" ? (value as JsonObject)[key] : undefined;
  const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
  const legs = list(field(list(field(raw, "Routes"))[0], "Legs"));
  const notices = [raw, ...legs.flatMap(leg => ["VehicleLegDetails", "FerryLegDetails", "PedestrianLegDetails"].map(key => field(leg, key)))]
    .flatMap(holder => list(field(holder, "Notices")));
  return [...new Set(notices.map(notice => {
    const code = field(notice, "Code");
    return typeof code === "string" && /^[A-Za-z]{1,60}$/.test(code) ? code : "unrecognized";
  }))];
}
function logNoticeCodes(codes: readonly string[]): void {
  createLogger().warn({ codes }, "navegação do app: avisos do serviço de rotas");
}
export function normalizeAwsRoute(raw: unknown): NavigationRoute {
  const route = obj(array(obj(raw).Routes, 10)[0]);
  const summary = obj(route.Summary);
  const geometry: NavPoint[] = [];
  const steps: NavigationStep[] = [];
  for (const rawLeg of array(route.Legs, 100)) {
    const leg = obj(rawLeg);
    const line = array(obj(leg.Geometry).LineString).map(point);
    const base = geometry.length;
    geometry.push(...line);
    const details = obj(leg.VehicleLegDetails ?? leg.FerryLegDetails);
    for (const rawStep of array(details.TravelSteps, 20_000)) {
      const step = obj(rawStep);
      const type = typeof step.Type === "string" ? step.Type : "Other";
      const maneuver = step[`${type}StepDetails`];
      const nextRoad = step.NextRoad ? obj(step.NextRoad) : null;
      const modifier = awsModifier(maneuver);
      // O app não tem frase neutra: sem lado ele diria "Siga em frente" numa curva. Recusar é melhor que inventar o sentido.
      if (type === "Turn" && modifier === null) throw new NavigationError(503, "navigation_unavailable");
      // `ExitNumber` é a placa da saída da rodovia; na rotatória só o número relativo serve.
      const roundabout = type.startsWith("Roundabout");
      const exit = roundabout ? null : localized(step.ExitNumber);
      const relativeExit = roundabout && maneuver ? obj(maneuver).RelativeExit : null;
      steps.push({ index: steps.length, type: awsTypes[type] ?? "other", modifier,
        road_name: nextRoad ? localized(nextRoad.RoadName) : null,
        exit_number: typeof relativeExit === "number" && Number.isInteger(relativeExit) && relativeExit > 0 ? relativeExit : exit && /^\d+$/.test(exit) ? Number(exit) : null,
        distance_meters: number(step.Distance), duration_seconds: number(step.Duration), geometry_offset: base + offset(step.GeometryOffset, line.length) });
    }
  }
  if (geometry.length < 2 || geometry.length > 100_000 || steps.length > 20_000) throw new NavigationError(503, "navigation_unavailable");
  return { route_id: randomUUID(), distance_meters: number(summary.Distance), duration_seconds: number(summary.Duration), geometry, steps, attribution: "© Amazon Location Service, HERE" };
}

// Valhalla /route usa polyline6. Nunca simplificar: geometry_offset aponta para os vértices originais.
export function decodePolyline6(encoded: unknown): NavPoint[] {
  if (typeof encoded !== "string" || encoded.length > 2_000_000) throw new NavigationError(503, "navigation_unavailable");
  const shape = encoded;
  let index = 0, latitude = 0, longitude = 0;
  const points: NavPoint[] = [];
  function delta(): number {
    let result = 0, shift = 0, byte: number;
    do {
      if (index >= shape.length || shift > 30) throw new NavigationError(503, "navigation_unavailable");
      byte = shape.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) throw new NavigationError(503, "navigation_unavailable");
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >>> 1) : result >>> 1;
  }
  while (index < encoded.length) {
    latitude += delta(); longitude += delta();
    points.push(point([longitude / 1e6, latitude / 1e6]));
    if (points.length > 100_000) throw new NavigationError(503, "navigation_unavailable");
  }
  return points;
}
const valhallaTypes: Record<number, NavStepType> = { 1: "depart", 2: "depart", 3: "depart", 4: "arrive", 5: "arrive", 6: "arrive", 7: "continue", 8: "continue", 9: "turn", 10: "turn", 11: "turn", 12: "u_turn", 13: "u_turn", 14: "turn", 15: "turn", 16: "turn", 17: "ramp", 18: "ramp", 19: "ramp", 20: "exit_highway", 21: "exit_highway", 22: "keep", 23: "keep", 24: "keep", 25: "enter_highway", 26: "roundabout_enter", 27: "roundabout_exit", 37: "enter_highway", 38: "enter_highway" };
const valhallaModifiers: Record<number, NavModifier> = { 8: "straight", 9: "slight_right", 10: "right", 11: "sharp_right", 12: "right", 13: "left", 14: "sharp_left", 15: "left", 16: "slight_left", 17: "straight", 18: "right", 19: "left", 20: "right", 21: "left", 22: "straight", 23: "right", 24: "left", 37: "right", 38: "left" };
export function normalizeValhallaRoute(raw: unknown): NavigationRoute {
  const trip = obj(obj(raw).trip);
  if (trip.status !== 0 || trip.units !== "kilometers") throw new NavigationError(503, "navigation_unavailable");
  const summary = obj(trip.summary);
  const geometry: NavPoint[] = [], steps: NavigationStep[] = [];
  for (const rawLeg of array(trip.legs, 100)) {
    const leg = obj(rawLeg);
    const line = decodePolyline6(leg.shape);
    const base = geometry.length;
    geometry.push(...line);
    for (const rawStep of array(leg.maneuvers, 20_000)) {
      const step = obj(rawStep), type = number(step.type);
      const exit = step.roundabout_exit_count;
      steps.push({ index: steps.length, type: valhallaTypes[type] ?? "other", modifier: valhallaModifiers[type] ?? null,
        road_name: Array.isArray(step.street_names) ? name(step.street_names[0]) : null,
        exit_number: typeof exit === "number" && Number.isInteger(exit) && exit > 0 ? exit : null,
        distance_meters: number(step.length) * 1000, duration_seconds: number(step.time), geometry_offset: base + offset(step.begin_shape_index, line.length) });
    }
  }
  if (geometry.length < 2 || geometry.length > 100_000 || steps.length > 20_000) throw new NavigationError(503, "navigation_unavailable");
  return { route_id: randomUUID(), distance_meters: number(summary.length) * 1000, duration_seconds: number(summary.time), geometry, steps, attribution: "© OpenStreetMap contributors · Valhalla" };
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new NavigationError(503, "navigation_unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 8_000_000) throw new NavigationError(503, "navigation_unavailable");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { await reader.cancel(); }
}
export function createNavigationProvider(config: NavigationConfig, fetchImpl: typeof fetch = fetch, onNotices: (codes: readonly string[]) => void = logNoticeCodes) {
  return async (mode: "open" | "aws", origin: NavPoint, destination: NavPoint): Promise<NavigationRoute> => {
    const url = mode === "open" ? new URL("route", config.openRoutingBaseUrl.replace(/\/?$/, "/")) : new URL(`https://routes.geo.${config.awsRegion}.amazonaws.com/v2/routes`);
    if (mode === "aws") url.searchParams.set("key", config.awsServerKey);
    const body = mode === "open" ? {
      locations: [{ lon: origin[0], lat: origin[1] }, { lon: destination[0], lat: destination[1] }], costing: "auto",
      directions_options: { language: "pt-BR", units: "kilometers" },
    } : { Origin: origin, Destination: destination, TravelMode: "Car", DepartNow: true, TravelStepType: "TurnByTurn", LegGeometryFormat: "Simple", LegAdditionalFeatures: ["TravelStepInstructions", "Summary"], Languages: ["pt-BR"] };
    try {
      const response = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000), redirect: "error" });
      const raw = await readJson(response);
      if (mode === "open") return normalizeValhallaRoute(raw);
      const codes = awsNoticeCodes(raw);
      if (codes.length > 0) onNotices(codes);
      return normalizeAwsRoute(raw);
    } catch { throw new NavigationError(503, "navigation_unavailable"); }
  };
}
