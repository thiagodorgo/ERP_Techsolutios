import assert from "node:assert/strict";
import test from "node:test";
import { installMiniDom, text } from "./helpers/mini-dom";
import type { WorkOrderDetail } from "../src/modules/work-orders/work-orders.types";

const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MapTab } = await import("../src/modules/work-orders/components/tabs/MapTab");

test("T-W06 estados da aba Mapa (carregando, erro → linha reta com aviso, sem permissão, desligado)", async (t) => {
  const original = process.env.VITE_AWS_LOCATION_ROUTES_ENABLED;
  process.env.VITE_AWS_LOCATION_ROUTES_ENABLED = "true";
  t.after(() => {
    if (original === undefined) delete process.env.VITE_AWS_LOCATION_ROUTES_ENABLED;
    else process.env.VITE_AWS_LOCATION_ROUTES_ENABLED = original;
  });
  const host = dom.doc.createElement("div");
  dom.doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  t.after(() => React.act(() => root.unmount()));
  const context = { tenantId: "tenant-a", token: "test-session" };
  const initialData = {
    origin: { latitude: -23, longitude: -46, address: "Origem" },
    destination: { latitude: -24, longitude: -47, address: "Destino" },
    technician: { latitude: -22, longitude: -45, capturedAt: "2026-12-20T12:00:00Z" },
    bases: [],
  };
  const workOrder: WorkOrderDetail = {
    id: "os", code: "OS-1", title: "Reboque", status: "assigned", priority: "high",
    checklistId: null, createdAt: "2026-12-20T12:00:00Z", links: null,
  };
  const render = (id: string, permissions: readonly string[] = ["work_orders:read"]) => React.act(async () => {
    root.render(<MapTab context={context} initialData={initialData} workOrder={{ ...workOrder, id }} permissions={permissions} />);
  });
  let complete!: (response: Response) => void;
  const fetchStub = t.mock.method(globalThis, "fetch", (input: unknown) => {
    assert.match(String(input), /work-orders\/(error|denied|disabled|road)\/route$/);
    return new Promise<Response>((resolve) => { complete = resolve; });
  });
  await render("error");
  assert.match(text(host), /Calculando rota pela rua/);
  const respond = (response: Response) => React.act(async () => { complete(response); });
  await respond(Response.json({}, { status: 500 }));
  assert.match(text(host), /Linha reta \(rota indisponível\)/);
  assert.match(text(host), /distância aproximada em linha reta/);
  await render("denied");
  await respond(Response.json({}, { status: 403 }));
  assert.match(text(host), /sem permissão|não tem permissão/);
  await render("disabled");
  await respond(Response.json({ data: { mode: "straight-line", reason: "disabled" } }));
  assert.match(text(host), /Serviço de rotas desligado/);
  await render("road");
  await respond(Response.json({ data: {
    mode: "road", distanceMeters: 12000, durationSeconds: 540,
    geometry: [[-45, -22], [-46, -23], [-47, -24]], toll: { amount: 15, currency: "BRL" },
  } }));
  assert.match(text(host), /9 min — tempo estimado para carro, com trânsito/);
  assert.match(text(host), /Pedágio estimado · R\$ 15,00/);
  await render("hidden", []);
  assert.match(text(host), /não tem permissão/);
  assert.equal(fetchStub.mock.callCount(), 4);
});
