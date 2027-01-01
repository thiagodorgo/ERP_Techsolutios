import assert from "node:assert/strict";
import test from "node:test";
import { getLatestFieldLocations } from "../src/modules/operations/map/operations-map.service";
import { adaptVehiclePositionLayer } from "../src/modules/operations/map/vehicle-assignments.service";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { OperationsVehiclesPanel } from "../src/modules/operations/map/components/OperationsVehiclesPanel";
import { fixVehicle, getOpenVehicleCalls, releaseVehicle } from "../src/modules/operations/map/vehicle-assignments.service";
import { vehicleChoicePayload, vehicleHolderWarning } from "../src/modules/operations/dispatches/components/DispatchVehiclePicker";

test("T-16 carro com outro técnico exige aviso nominal; detentor oculto não revela identidade", () => {
  const vehicle = { id: "car", plate: "AAA1A11", model: "Guincho", holder: { operatorUserId: "tech-a", name: "Técnico A" } };
  assert.equal(vehicleHolderWarning(vehicle, "tech-b"), "Este carro está com Técnico A. Trocar o responsável?");
  assert.equal(vehicleHolderWarning(vehicle, "tech-a"), undefined);
  assert.equal(vehicleHolderWarning({ ...vehicle, holder: null }, "tech-b"), undefined);
  assert.equal(vehicleHolderWarning({ ...vehicle, holder: { hidden: true } }, "tech-b"), "Este carro está com um técnico fora do seu alcance. Trocar o responsável?");
});

test("T-16 fixar, passar, soltar e alocar com o carro: corpo real e ações ocultas", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const props = { positions: { enabled: false, items: [] }, onPan: () => {}, onChanged: () => {} };
  assert.equal(renderToString(createElement(OperationsVehiclesPanel, { ...props, context: { permissions: ["field_location:read"] } })), "");
  const loading = renderToString(createElement(OperationsVehiclesPanel, { ...props, context: { permissions: ["field_dispatch:create"] } }));
  assert.match(loading, /Carregando veículos/); assert.doesNotMatch(loading, /Salvar fixo|Soltar fixo|Ver histórico/);
  assert.deepEqual(vehicleChoicePayload(""), {}); assert.deepEqual(vehicleChoicePayload("none"), { towVehicleId: null });
  assert.deepEqual(vehicleChoicePayload("car"), { towVehicleId: "car" });
  const original = globalThis.fetch;
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ data: { released: true } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const context = { token: "test", permissions: ["field_dispatch:create"] };
    await fixVehicle(context, "car", "tech-a", false);
    await fixVehicle(context, "car", "tech-b", true);
    await releaseVehicle(context, "car");
    assert.deepEqual(calls, [
      { url: "/api/v1/operations/vehicle-assignments/car", method: "PUT", body: { operatorUserId: "tech-a", replace: false } },
      { url: "/api/v1/operations/vehicle-assignments/car", method: "PUT", body: { operatorUserId: "tech-b", replace: true } },
      { url: "/api/v1/operations/vehicle-assignments/car", method: "DELETE", body: undefined },
    ]);
  } finally { globalThis.fetch = original; }
});

test("T-17 a camada de carros e os selos só aparecem quando podem", async () => {
  process.env.VITE_USE_MOCKS = "false";
  assert.deepEqual(adaptVehiclePositionLayer({ enabled: false, items: [{ vehicleId: "secret" }] }), { enabled: false, items: [] });
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url); calls.push(path);
    const data = path.includes("field-locations/latest") ? { data: [{ id: "loc", operatorUserId: "tech", displayName: "Técnico", status: "in_service", latitude: -23, longitude: -46, capturedAt: new Date().toISOString() }] }
      : path.includes("work-orders?") ? { data: { items: [{ id: "wo", code: "OS-1", title: "Atendimento", status: "in_progress", priority: "high", assigned_user_id: "tech", vehicle_id: "car", created_at: "2027-01-01T00:00:00Z" }], pagination: { total: 1, limit: 100, offset: 0 } } }
      : { data: { items: [], pagination: { total: 0 } } };
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const actions = ["field_location:read", "work_orders:read", "maintenance_orders:read", "insurance_policies:read"];
    const result = await getLatestFieldLocations({ token: "test", permissions: actions });
    assert.equal(result.locations[0]?.currentWorkOrder?.vehicleId, "car", JSON.stringify({ result, calls }));
    assert.deepEqual(calls.filter(path => /maintenance-orders|insurance-policies/.test(path)), []);
    calls.length = 0;
    await getLatestFieldLocations({ token: "test", permissions: [...actions, "screen:fleet.maintenance", "screen:fleet.insurance"] });
    assert.equal(calls.filter(path => path.includes("maintenance-orders")).length, 1);
    assert.equal(calls.filter(path => path.includes("insurance-policies")).length, 1);
  } finally { globalThis.fetch = original; }
});

test("CA-16 a troca do fixo oferece só chamados em andamento e exige leitura mais alocação", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const original = globalThis.fetch;
  const calls: string[] = [];
  const common = { workOrderId: "wo", operatorUserId: "tech", towVehicleId: "car", createdAt: "2027-01-01T00:00:00Z" };
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ items: [{ ...common, id: "open", status: "accepted" }, { ...common, id: "closed", status: "completed" }], pagination: { total: 2, limit: 100, offset: 0 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await getOpenVehicleCalls({ permissions: ["field_dispatch:create"] }), { items: [] });
    assert.deepEqual(await getOpenVehicleCalls({ permissions: ["field_dispatch:read"] }), { items: [] });
    assert.equal(calls.length, 0);
    const result = await getOpenVehicleCalls({ token: "test", permissions: ["field_dispatch:create", "field_dispatch:read"] });
    assert.deepEqual(result.items.map(item => item.id), ["open"]);
    assert.equal(result.items[0]?.towVehicleId, "car");
    assert.deepEqual(calls, ["/api/v1/operations/dispatches?limit=100&offset=0"]);
  } finally { globalThis.fetch = original; }
});

test("T-15 as OS ficam no mapa sem nenhum técnico localizado", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url);
    calls.push(path);
    const data = path.includes("work-orders?") ? { items: [{ id: "wo", code: "OS-1", title: "Atendimento", status: "open", priority: "medium", serviceLatitude: -23, serviceLongitude: -46 }], pagination: { total: 1, limit: 100, offset: 0 } } : { data: [] };
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await getLatestFieldLocations({ token: "test", permissions: ["work_orders:read"] });
    assert.equal(result.workOrderPins?.length, 1);
    assert.ok(calls.some(path => path.includes("work-orders?")));
  } finally { globalThis.fetch = original; }
});
