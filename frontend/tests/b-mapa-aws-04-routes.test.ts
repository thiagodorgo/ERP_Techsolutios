import assert from "node:assert/strict";
import test from "node:test";
import { installMiniDom, text } from "./helpers/mini-dom";
import { buildAllocationCandidates, formatAllocationRoute, formatToll } from "../src/modules/operations/map/allocation";
import { buildWorkOrderRouteFeatureCollection } from "../src/modules/operations/map/map/routeLines";
import { activeRoutePairs, allocationRoutePairs, postOperationsMapRoutes } from "../src/modules/operations/map/operations-map-routes.service";
import type {
  FieldLocationItem, OperationsMapWorkOrderPin, OperationsRoutePair, OperationsRouteResult,
} from "../src/modules/operations/map/operations-map.types";

const location: FieldLocationItem = {
  id: "loc", operatorId: "operator", userId: "user", displayName: "Técnico",
  status: "available", latitude: -23.1, longitude: -46.1, capturedAt: "2026-12-20T12:00:00Z", isStale: false,
};
const pin: OperationsMapWorkOrderPin = {
  id: "active", code: "OS-1", title: "Reboque", status: "in_progress", priority: "high",
  latitude: -23.2, longitude: -46.2, assignedUserId: "user",
};
const road: OperationsRouteResult = {
  workOrderId: pin.id, mode: "road", geometry: [[-46.1, -23.1], [-46.3, -23.3], [-46.2, -23.2]],
  distanceMeters: 12000, durationSeconds: 540, computedAt: "2026-12-20T12:00:00Z",
};

test("P-MAPA-PEDAGIO-BRL — pedágio formatado como moeda R$ 12,40, nunca \"12,4 BRL\"", () => {
  assert.equal(formatToll(12.4, "BRL"), "R$ 12,40");
  assert.equal(formatToll(15, "BRL"), "R$ 15,00");
  assert.equal(formatToll(0.5, "BRL"), "R$ 0,50");
});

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
  const fetchStub = t.mock.method(globalThis, "fetch", async (input, init) => {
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
  await postOperationsMapRoutes({ tenantId: "tenant-test", token: "test-session" }, [...activeRoutePairs(pins, [location]), ...allocationRoutePairs("open-0", candidates)]);
  assert.equal(fetchStub.mock.callCount(), 1);
});

test("T-W05 cadência de cinco minutos por par no Mapa Operacional", async (t) => {
  const dom = installMiniDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useOperationsMapRoutes } = await import("../src/modules/operations/map/useOperationsMap");
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  t.mock.method(performance, "now", () => Date.now());

  const context = { tenantId: "tenant-test", token: "test-session" };
  const first = { workOrderId: "os-a", fieldLocationUserId: "user-a" };
  const second = { workOrderId: "os-b", fieldLocationUserId: "user-b" };
  const calls: OperationsRoutePair[][] = [];
  t.mock.method(globalThis, "fetch", async (_input, init) => {
    const { items } = JSON.parse(String(init?.body)) as { items: OperationsRoutePair[] };
    calls.push(items);
    return Response.json({ data: { items: items.map(({ workOrderId }) => ({ ...road, workOrderId })) } });
  });

  const host = dom.doc.createElement("div");
  dom.doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  t.after(() => React.act(() => root.unmount()));
  function Routes({ pairs }: { pairs: readonly OperationsRoutePair[] }) {
    const routes = useOperationsMapRoutes(context, pairs, true, { periodic: true });
    return React.createElement("span", null, routes.items.map((item) => item?.workOrderId).join(","));
  }
  const render = (pairs: readonly OperationsRoutePair[]) =>
    React.act(async () => root.render(React.createElement(Routes, { pairs })));
  const advance = (ms: number) => React.act(async () => t.mock.timers.tick(ms));

  await render([first]);
  assert.deepEqual(calls, [[first]]);
  await advance(60_000);
  await render([first, second]);
  assert.deepEqual(calls, [[first], [second]]);
  assert.equal(text(host), "os-a,os-b");
  await advance(239_999);
  assert.deepEqual(calls, [[first], [second]]);
  await advance(1);
  assert.deepEqual(calls, [[first], [second], [first]]);
  await advance(59_999);
  assert.deepEqual(calls, [[first], [second], [first]]);
  await advance(1);
  assert.deepEqual(calls, [[first], [second], [first], [second]]);
});
