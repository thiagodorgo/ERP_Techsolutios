import assert from "node:assert/strict";
import test from "node:test";
import { buildMapCalls, countMapCalls, filterMapCalls, groupMapCalls, mapCallDispatchState, resolveMapTechnicianName, selectDispatchesByWorkOrder, toggleMapCallFilter } from "../src/modules/operations/map/map-calls.logic";
import { selectMappableWorkOrders } from "../src/modules/operations/map/operations-map.adapter";
import { getLatestFieldLocations } from "../src/modules/operations/map/operations-map.service";
import { mergeOperationsMapRefresh, shouldUseOperationsMapPollingFallback } from "../src/modules/operations/map/useOperationsMap";
import { canReadMapRemovals, listAllMapRemovals } from "../src/modules/operations/map/hooks/useMapRemovals";
import type { MapCallFilter } from "../src/modules/operations/map/map-calls.logic";
import type { OperationsMapApiContext, OperationsMapData, OperationsMapWorkOrderWithoutLocation, FieldLocationItem } from "../src/modules/operations/map/operations-map.types";
import type { DispatchListItem, DispatchStatus } from "../src/modules/operations/dispatches/dispatches.types";
import type { RemovalItem } from "../src/modules/patios/requests/requests.types";
import type { WorkOrderListItem, WorkOrderStatus } from "../src/modules/work-orders/work-orders.types";
import { installMiniDom } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const order = (id = "w1", status: WorkOrderStatus = "open"): OperationsMapWorkOrderWithoutLocation => ({ id, code: `OS-${id}`, title: "Remoção", status, priority: "medium" });
const dispatch = (status: DispatchStatus = "assigned", workOrderId = "w1", updatedAt = "2027-01-01T12:00:00Z"): DispatchListItem => ({ id: `d-${status}`, workOrderId, operatorUserId: "tech", status, priority: "medium", createdAt: updatedAt, updatedAt });
const removal = (id = "r1", workOrderId: string | null = "w1"): RemovalItem => ({
  id, workOrderId, status: "RECEIVED", plate: "AAA1A11", ownerName: null, vehicleModel: null, vehicleColor: null,
  pendingFields: [], hasNewInfo: false, joinedCount: 0, requestedAt: "2027-01-01T00:00:00Z", receivedAt: null,
  updatedAt: "2027-01-01T00:00:00Z", authorityName: "Autoridade", authorityUnitName: null, towType: null,
  occurrenceType: null, city: null, state: null, address: null, vehicleQuantity: null, yardId: null, yardName: null, towKmToDelivery: null,
});
const data = (overrides: Partial<OperationsMapData> = {}): OperationsMapData => ({
  locations: [], source: "api", workOrdersKnown: true, dispatchesKnown: true,
  workOrdersWithoutLocation: [order()], dispatchesByWorkOrder: new Map(), ...overrides,
});
const context: OperationsMapApiContext = { token: "test", tenantId: "org-test", permissions: ["work_orders:read", "field_dispatch:read", "field_dispatch:create", "authority_removals:read", "screen:patios.authorityRemovals"] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function withFetch(run: (path: string, init?: RequestInit) => Response | Promise<Response>, body: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input, init) => Promise.resolve(run(String(input), init))) as typeof fetch;
  try { await body(); } finally { globalThis.fetch = original; }
}

test("T-08 recebidas: une pela ordem, mantém rascunho e ordem sem endereço", () => {
  const calls = buildMapCalls(data({ workOrdersWithoutLocation: [order(), order()] }), [removal(), removal("r2", null)]);
  assert.deepEqual(calls.map((call) => call.id), ["w1", "removal:r2"]);
  assert.equal(calls[0]!.removal?.id, "r1");
  assert.equal(calls[1]!.workOrderId, null);
  assert.equal(calls[1]!.canDispatch, false);
  assert.equal(calls[1]!.priority, "unknown");
  assert.equal(groupMapCalls(calls).received.length, 2);
  for (const call of calls) assert.equal("latitude" in call || "longitude" in call, false);
  const selected = selectMappableWorkOrders([{ ...order(), createdAt: "2027-01-01T00:00:00Z", serviceAddress: null } as WorkOrderListItem]);
  assert.deepEqual(selected.withoutLocation.map((item) => item.id), ["w1"]);
});

test("T-08 E-03 cada combinação de ordem e despacho tem a caixa correta", () => {
  for (const status of ["open", "assigned", "accepted", "on_route", "on_site", "in_progress", "paused"] as const) {
    for (const ds of [undefined, "draft", "assigned", "accepted", "reassigned", "on_route", "arrived", "in_service", "completed", "cancelled", "failed"] as const) {
      const d = ds ? dispatch(ds) : undefined;
      const calls = buildMapCalls(data({ workOrdersWithoutLocation: [order("w1", status)], dispatchesByWorkOrder: selectDispatchesByWorkOrder(d ? [d] : []) }));
      const groups = groupMapCalls(calls);
      const received = status === "open" && (!ds || ["draft", "completed", "cancelled", "failed"].includes(ds));
      assert.equal(groups.received.length, received ? 1 : 0, `${status}/${ds}`);
      assert.equal(groups.inService.length, received ? 0 : 1, `${status}/${ds}`);
      assert.equal(calls[0]!.canDispatch, !ds || ["draft", "cancelled", "failed"].includes(ds), `${status}/${ds}`);
    }
  }
  for (const status of ["completed", "cancelled", "rejected"] as const) {
    const calls = buildMapCalls(data({ workOrdersWithoutLocation: [order("w1", status)] }));
    assert.deepEqual(groupMapCalls(calls), { received: [], inService: [] });
    assert.equal(calls[0]!.canDispatch, false);
  }
});

test("T-08 despacho aberto vence encerrado recente; encerrados usam data e desempate estável", () => {
  const open = dispatch("draft", "w1", "2026-12-31T12:00:00Z");
  const closed = dispatch("completed");
  for (const items of [[open, closed], [closed, open]]) assert.equal(selectDispatchesByWorkOrder(items).get("w1"), open);
  const newer = dispatch("failed", "w1", "2027-01-02T12:00:00Z");
  assert.equal(selectDispatchesByWorkOrder([closed, newer]).get("w1"), newer);
  const active = dispatch("assigned");
  assert.equal(selectDispatchesByWorkOrder([active, open]).get("w1"), active);
});

test("T-09 filtros: contagem igual à lista filtrada em cada grupo", () => {
  const calls = buildMapCalls(data({
    workOrdersWithoutLocation: [{ ...order(), priority: "urgent" }, order("w2", "on_route"), order("w3", "assigned"), order("w4", "in_progress")],
    workOrderPins: [{ ...order("w5"), latitude: -23, longitude: -46 }],
  }), [removal()]);
  const groups = groupMapCalls(calls);
  assert.equal(countMapCalls(groups.received).urgent, 1);
  assert.equal(countMapCalls(groups.received).all, 2);
  assert.equal(countMapCalls(groups.received).authority, 1);
  assert.equal(countMapCalls(groups.received).withoutLocation, 1);
  assert.equal(countMapCalls(groups.inService).onRoute, 1);
  assert.equal(countMapCalls(groups.inService).waiting, 1);
  assert.equal(countMapCalls(groups.inService).onSite, 1);
  for (const group of Object.values(groups)) for (const [filter, count] of Object.entries(countMapCalls(group))) {
    assert.equal(filterMapCalls(group, filter as MapCallFilter).length, count);
  }
  assert.equal(toggleMapCallFilter("all", "urgent"), "urgent");
  assert.equal(toggleMapCallFilter("urgent", "urgent"), "all");
});

test("T-10 falha dos despachos nunca habilita Despachar", async () => {
  assert.equal(mapCallDispatchState(undefined, false), "unknown");
  assert.equal(mapCallDispatchState(dispatch("draft"), false), "unknown");
  await withFetch((path) => path.includes("/operations/dispatches?") ? json({}, 503)
    : path.includes("/work-orders?") ? json({ items: [order()], pagination: { total: 1 } }) : json({ data: [] }), async () => {
    const result = await getLatestFieldLocations(context);
    assert.equal(result.workOrdersKnown, true);
    assert.equal(result.dispatchesKnown, false);
    const call = buildMapCalls(result)[0]!;
    assert.equal(call.dispatchState, "unknown");
    assert.equal(call.canDispatch, false);
  });
});

test("T-22 E-04 erro de ordens mantém IDs, endereço e despacho do último dado bom", () => {
  const current = data({ dispatchesByWorkOrder: selectDispatchesByWorkOrder([dispatch()]) });
  const merged = mergeOperationsMapRefresh(current, data({ workOrdersKnown: false, workOrdersWithoutLocation: undefined, dispatchesKnown: false, dispatchesByWorkOrder: undefined }));
  assert.equal(merged.workOrdersWithoutLocation, current.workOrdersWithoutLocation);
  assert.equal(merged.dispatchesByWorkOrder, current.dispatchesByWorkOrder);
  assert.equal(merged.workOrdersKnown, false);
  assert.equal(merged.dispatchesKnown, false);
  assert.equal(buildMapCalls(merged)[0]!.id, "w1");
  assert.equal(buildMapCalls(merged)[0]!.canDispatch, false);
  const empty = mergeOperationsMapRefresh(merged, data({ workOrdersWithoutLocation: [] }));
  assert.deepEqual(empty.workOrdersWithoutLocation, []);
  assert.equal(empty.dispatchesKnown, true);
});

test("T-22 erro de localização não apaga uma leitura boa de ordens; polling segue com SSE conectado", () => {
  const merged = mergeOperationsMapRefresh(data(), data({ source: "fallback", workOrdersWithoutLocation: [order("new")] }));
  assert.equal(merged.workOrdersWithoutLocation?.[0]?.id, "new");
  for (const status of ["connected", "degraded", "fallback", "unavailable"] as const) {
    assert.equal(shouldUseOperationsMapPollingFallback(true, status), true);
    assert.equal(shouldUseOperationsMapPollingFallback(false, status), false);
  }
});

test("T-24 nome: localização, opções de despacho, falta real; Bairro nunca vem do endereço", async () => {
  const names = new Map([["tech", "Técnico das opções"]]);
  assert.equal(resolveMapTechnicianName("tech", [], names), "Técnico das opções");
  assert.equal(resolveMapTechnicianName("other", [], names), "Nome indisponível");
  const location = { operatorId: "tech", userId: "tech", displayName: "Nome da localização" } as FieldLocationItem;
  assert.equal(resolveMapTechnicianName("tech", [location], names), "Nome da localização");
  const named = buildMapCalls(data({ workOrdersWithoutLocation: [{ ...order("w1", "assigned"), assignedUserId: "tech" }], technicianOptions: names }));
  assert.equal(named[0]!.technicianName, "Técnico das opções");
  assert.equal(named[0]!.canDispatch, true, "ordem em andamento sem despacho continua despachável");
  assert.equal(resolveMapTechnicianName("tech", [{ ...location, displayName: "Nome indisponível" }], names), "Técnico das opções");
  const selected = selectMappableWorkOrders([
    { ...order(), serviceAddress: "Rua Teste, Centro", neighborhood: "Bairro real" },
    { ...order("w2"), serviceAddress: "Rua Teste, Centro" },
  ] as WorkOrderListItem[]);
  const calls = buildMapCalls(data({ workOrdersWithoutLocation: selected.withoutLocation }));
  assert.equal(calls[0]!.neighborhood, "Bairro real");
  assert.equal(calls[1]!.neighborhood, null);
  const paths: string[] = [];
  await withFetch((path) => {
    paths.push(path);
    return json(path.includes("/users/options") ? { data: [{ id: "tech", name: "Técnico das opções" }] }
      : path.includes("/field-locations/latest") ? { data: [{ id: "loc", operatorUserId: "tech", latitude: -23, longitude: -46, capturedAt: "2027-01-01T12:00:00Z" }] }
      : { items: [], pagination: { total: 0 } });
  }, async () => {
    const result = await getLatestFieldLocations(context);
    assert.equal(result.locations[0]?.displayName, "Técnico das opções");
    assert.ok(paths.some((path) => path.includes("/users/options?purpose=dispatch")));
    paths.length = 0;
    await getLatestFieldLocations({ ...context, permissions: ["field_location:read"] });
    assert.equal(paths.some((path) => path.includes("/users/options")), false);
  });
});

test("T-10 E-04 sucesso vazio é conhecido; erro na segunda página nunca publica lista parcial", async () => {
  let fail = false;
  await withFetch((path) => {
    if (path.includes("/work-orders?")) {
      if (!fail) return json({ items: [], pagination: { total: 0 } });
      return path.includes("offset=1") ? json({}, 503) : json({ items: [order()], pagination: { total: 2, limit: 1 } });
    }
    if (path.includes("/operations/dispatches?")) {
      if (!fail) return json({ items: [], pagination: { total: 0 } });
      return path.includes("offset=1") ? json({}, 503) : json({ items: [dispatch()], pagination: { total: 2, limit: 1 } });
    }
    return json({ data: [] });
  }, async () => {
    const empty = await getLatestFieldLocations(context);
    assert.equal(empty.workOrdersKnown, true);
    assert.equal(empty.dispatchesKnown, true);
    assert.deepEqual(empty.workOrdersWithoutLocation, []);
    assert.equal(empty.dispatchesByWorkOrder?.size, 0);
    fail = true;
    const failed = await getLatestFieldLocations(context);
    assert.equal(failed.workOrdersKnown, false);
    assert.equal(failed.dispatchesKnown, false);
    assert.equal(failed.workOrdersWithoutLocation, undefined);
    assert.equal(failed.dispatchesByWorkOrder, undefined);
  });
});

test("T-09 todas as páginas de ordens e despachos alimentam grupos e contagens", async () => {
  const paths: string[] = [];
  await withFetch((path) => {
    paths.push(path);
    const query = new URL(path, "http://local.test").searchParams;
    if (path.includes("/work-orders?")) {
      const offset = Number(query.get("offset"));
      return json({ items: offset === 0 ? [{ ...order(), priority: "urgent" }] : [order("w2")], pagination: { limit: 1, offset, total: 2 } });
    }
    if (path.includes("/operations/dispatches?")) {
      const offset = Number(query.get("offset"));
      return json({ items: offset === 0 ? [dispatch("draft")] : [dispatch("assigned", "w2")], pagination: { limit: 1, offset, total: 2 } });
    }
    return json({ data: [] });
  }, async () => {
    const result = await getLatestFieldLocations(context);
    assert.equal(result.dispatchesByWorkOrder?.size, 2);
    const groups = groupMapCalls(buildMapCalls(result));
    assert.deepEqual(groups.received.map((call) => call.id), ["w1"]);
    assert.deepEqual(groups.inService.map((call) => call.id), ["w2"]);
    assert.equal(countMapCalls(groups.received).urgent, 1);
    assert.equal(countMapCalls(groups.inService).waiting, 1);
    assert.equal(paths.filter((path) => path.includes("offset=1")).length, 2);
  });
});

test("T-09 autoridades: 200 por página, sem parciais nem leitura sem as duas chaves", async () => {
  let calls = 0;
  let failSecond = false;
  await withFetch((path) => {
    calls++;
    const query = new URL(path, "http://local.test").searchParams;
    assert.equal(query.get("status"), "RECEIVED");
    assert.equal(query.get("limit"), "200");
    const offset = Number(query.get("offset"));
    if (failSecond && offset > 0) return json({}, 503);
    const items = offset === 0 ? Array.from({ length: 200 }, (_, i) => removal(`r${i}`, `w${i}`)) : [removal("r200", "w200")];
    return json({ data: items, pagination: { total: 201 } });
  }, async () => {
    const items = await listAllMapRemovals(context);
    assert.equal(items.length, 201);
    assert.equal(calls, 2);
    failSecond = true;
    await assert.rejects(listAllMapRemovals(context));
    const before = calls;
    for (const permissions of [["authority_removals:read"], ["screen:patios.authorityRemovals"], []]) {
      assert.equal(canReadMapRemovals({ ...context, permissions }), false);
      assert.deepEqual(await listAllMapRemovals({ ...context, permissions }), []);
    }
    assert.equal(calls, before);
  });
});

const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { useOperationsMapSnapshot } = await import("../src/modules/operations/map/useOperationsMap");
const { useMapRemovals } = await import("../src/modules/operations/map/hooks/useMapRemovals");
test("T-22 integração: autoridades acompanham refresh e evento real sem polling duplicado", async () => {
  let latest!: ReturnType<typeof useOperationsMapSnapshot>;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let reads = 0;
  let failed = false;
  const eventRead = deferred<void>();
  const ctx = { ...context, permissions: [...context.permissions!, "field_location:read"] };
  function Probe() { latest = useOperationsMapSnapshot(ctx); return null; }
  const intervalStart = dom.intervals.length;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  await withFetch((path, init) => {
    if (path.includes("/operations/field-events/stream")) return new Response(new ReadableStream<Uint8Array>({
      start(controller) { stream = controller; init?.signal?.addEventListener("abort", () => controller.close()); },
    }));
    if (path.includes("/authority-removals?")) {
      reads++;
      if (reads === 3) eventRead.resolve();
      return failed ? json({}, 503) : json({ data: [removal(`r${reads}`, null)], pagination: { total: 1 } });
    }
    return path.includes("/field-locations/latest") ? json({ data: [] }) : json({ items: [], pagination: { total: 0 } });
  }, async () => {
    globalThis.setInterval = dom.win.setInterval as unknown as typeof setInterval;
    globalThis.clearInterval = dom.win.clearInterval as unknown as typeof clearInterval;
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await React.act(async () => root.render(React.createElement(Probe)));
      assert.equal(reads, 1, "uma carga inicial da fila, coordenada pelo mapa");
      assert.equal(latest.removals.items[0]?.id, "r1");
      await React.act(async () => { await latest.refresh(); });
      assert.equal(reads, 2, "refresh após gravação também relê autoridades");
      assert.equal(latest.removals.items[0]?.id, "r2");
      await React.act(async () => {
        stream.enqueue(new TextEncoder().encode('event: field_ops_event\ndata: {"id":"ev","name":"changed"}\n\n'));
        await eventRead.promise;
      });
      assert.equal(latest.removals.items[0]?.id, "r3");
      assert.equal(dom.intervals.slice(intervalStart).filter((timer) => timer.fn && timer.ms === 30_000).length, 2,
        "só polling do mapa e camada de veículos; fila usa o relógio do mapa");
      failed = true;
      await React.act(async () => { await latest.refresh(); });
      assert.equal(latest.removals.status, "error");
      assert.equal(latest.removals.items[0]?.id, "r3");
      assert.equal(latest.workOrdersKnown, true, "falha da autoridade não derruba ordens");
    } finally {
      await React.act(async () => root.unmount()); dom.doc.body.removeChild(container);
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }
  });
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("T-22 resposta velha descartada, evento pendente relê e erro de ordens mantém formulário", async () => {
  const requests: ReturnType<typeof deferred<Response>>[] = [];
  let orderId = "initial";
  let ordersFail = false;
  let latest!: ReturnType<typeof useOperationsMapSnapshot>;
  let draft = "";
  let setDraft!: (text: string) => void;
  const ctx = { ...context, permissions: ["work_orders:read", "field_dispatch:read"] };
  function Probe() {
    latest = useOperationsMapSnapshot(ctx);
    [draft, setDraft] = React.useState("Observação digitada");
    return null;
  }
  await withFetch((path) => {
    if (path.includes("/field-locations/latest")) {
      const request = deferred<Response>(); requests.push(request); return request.promise;
    }
    if (path.includes("/work-orders?")) return ordersFail ? json({}, 503) : json({ items: [order(orderId)], pagination: { total: 1 } });
    return json({ items: [], pagination: { total: 0 } });
  }, async () => {
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await React.act(async () => root.render(React.createElement(Probe)));
      assert.equal(requests.length, 1);
      await React.act(async () => requests[0]!.resolve(json({ data: [] })));
      assert.equal(latest.workOrdersWithoutLocation?.[0]?.id, "initial");
      let old!: Promise<void>, fresh!: Promise<void>;
      await React.act(async () => { old = latest.refresh(); fresh = latest.refresh(); });
      assert.equal(requests.length, 3);
      orderId = "newest";
      await React.act(async () => { requests[2]!.resolve(json({ data: [] })); await fresh; });
      orderId = "obsolete";
      await React.act(async () => { requests[1]!.resolve(json({ data: [] })); await old; });
      assert.equal(latest.workOrdersWithoutLocation?.[0]?.id, "newest");
      let queued!: Promise<void>;
      await React.act(async () => { queued = latest.refresh(true); });
      await React.act(async () => { await latest.refresh(true); setDraft("Texto mantido durante a atualização"); });
      assert.equal(requests.length, 4);
      await React.act(async () => requests[3]!.resolve(json({ data: [] })));
      assert.equal(requests.length, 5, "evento durante leitura exige outra consulta ao terminar");
      ordersFail = true;
      await React.act(async () => { requests[4]!.resolve(json({ data: [] })); await queued; });
      assert.equal(latest.workOrdersKnown, false);
      assert.equal(latest.workOrdersWithoutLocation?.[0]?.id, "obsolete");
      assert.equal(draft, "Texto mantido durante a atualização");
      assert.match(latest.error ?? "", /chamados/);
    } finally {
      await React.act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    }
  });
});

test("T-24 autoridades: erro preserva lista; 403 limpa só a fila; resposta de outro contexto não volta", async () => {
  let ctx = context;
  let latest!: ReturnType<typeof useMapRemovals>;
  const requests: ReturnType<typeof deferred<Response>>[] = [];
  function Probe() { latest = useMapRemovals(ctx); return null; }
  await withFetch(() => { const request = deferred<Response>(); requests.push(request); return request.promise; }, async () => {
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    const page = () => json({ data: [removal()], pagination: { total: 1 } });
    try {
      await React.act(async () => root.render(React.createElement(Probe)));
      assert.equal(latest.status, "loading");
      await React.act(async () => requests[0]!.resolve(page()));
      assert.equal(latest.items.length, 1);
      let read!: Promise<void>;
      await React.act(async () => { read = latest.refresh(); });
      await React.act(async () => { requests[1]!.resolve(json({}, 503)); await read; });
      assert.equal(latest.items.length, 1);
      assert.equal(latest.stale, true);
      assert.equal(latest.status, "error");
      await React.act(async () => { read = latest.refresh(); });
      await React.act(async () => { requests[2]!.resolve(json({}, 403)); await read; });
      assert.equal(latest.status, "forbidden");
      assert.equal(latest.items.length, 0);
      await React.act(async () => { read = latest.refresh(); });
      ctx = { ...context, tenantId: "org-other" };
      await React.act(async () => root.render(React.createElement(Probe)));
      assert.equal(latest.items.length, 0);
      await React.act(async () => { requests[3]!.resolve(page()); await read; });
      assert.equal(latest.items.length, 0);
      await React.act(async () => requests[4]!.resolve(json({ data: [], pagination: { total: 0 } })));
      assert.equal(latest.status, "ready");
      assert.equal(latest.items.length, 0);
    } finally { await React.act(async () => root.unmount()); dom.doc.body.removeChild(container); }
  });
});
