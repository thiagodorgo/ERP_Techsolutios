import assert from "node:assert/strict";
import test from "node:test";
import { buildAllocationCandidates, formatAllocationRoute } from "../src/modules/operations/map/allocation";
import { buildWorkOrderRouteFeatureCollection } from "../src/modules/operations/map/map/routeLines";
import { activeRoutePairs, allocationRoutePairs, postOperationsMapRoutes } from "../src/modules/operations/map/operations-map-routes.service";
import type {
  FieldLocationItem, OperationsMapWorkOrderPin, OperationsRouteResult,
} from "../src/modules/operations/map/operations-map.types";

const location: FieldLocationItem = {
  id: "loc", operatorId: "operator", userId: "user", displayName: "Técnico",
  latitude: -23.1, longitude: -46.1, capturedAt: "2026-12-20T12:00:00Z", isStale: false,
};
const pin: OperationsMapWorkOrderPin = {
  id: "active", code: "OS-1", title: "Reboque", status: "in_progress", priority: "high",
  latitude: -23.2, longitude: -46.2, assignedUserId: "user",
};
const road: OperationsRouteResult = {
  workOrderId: pin.id, mode: "road", geometry: [[-46.1, -23.1], [-46.3, -23.3], [-46.2, -23.2]],
  distanceMeters: 12000, durationSeconds: 540, computedAt: "2026-12-20T12:00:00Z",
};

test('T-W04 road com N pontos → camada com N pontos e rótulo de carro com trânsito; straight-line → "linha reta"', () => {
  const route = (result: OperationsRouteResult) => buildWorkOrderRouteFeatureCollection(
    [pin], [location], new Map([[pin.id, result]]),
  ).features[0]?.geometry.coordinates;
  assert.deepEqual(route(road), road.geometry);
  const straight = { ...road, mode: "straight-line", reason: "disabled" } as const;
  assert.deepEqual(route(straight), [road.geometry[0], road.geometry[2]]);
  assert.equal(formatAllocationRoute(8, road), "12 km · 9 min — tempo estimado para carro, com trânsito");
  assert.match(formatAllocationRoute(8, straight), /linha reta \(rota indisponível\)/);
  assert.doesNotMatch(formatAllocationRoute(8, straight), /com trânsito/);
});

test("T-W05 20 OS → pedidos = em atendimento + 3", async (t) => {
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.match(String(input), /operations\/map\/routes\?includeTolls=false$/);
    assert.equal(init?.method, "POST");
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.items, [
      { workOrderId: "active", fieldLocationUserId: "user" },
      ...["user-0", "user-1", "user-2"].map((fieldLocationUserId) => ({ workOrderId: "open-0", fieldLocationUserId })),
    ]);
    return Response.json({ data: { items: [] } });
  });
  const pins = [pin, ...Array.from({ length: 19 }, (_, i) => ({ ...pin, id: "open-" + i, status: "open" as const }))];
  const technicians = Array.from({ length: 6 }, (_, i) => ({
    ...location, id: "loc-" + i, userId: "user-" + i, latitude: -23.2 + i / 100,
  }));
  const candidates = buildAllocationCandidates(technicians, { lat: pin.latitude, lng: pin.longitude }, new Map());
  await postOperationsMapRoutes({}, [...activeRoutePairs(pins, [location]), ...allocationRoutePairs("open-0", candidates)]);
  assert.equal((globalThis.fetch as typeof fetch & { mock: { callCount(): number } }).mock.callCount(), 1);
});
