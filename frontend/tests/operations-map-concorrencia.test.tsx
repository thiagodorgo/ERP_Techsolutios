import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf } from "./helpers/mini-dom";
import type { DispatchDetail, DispatchesApiContext } from "../src/modules/operations/dispatches/dispatches.types";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { createElement: h, act, StrictMode } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createMapDispatchActions, useMapDispatchActions } = await import("../src/modules/operations/map/hooks/useMapDispatchActions");
const { useDispatchFollowUp } = await import("../src/modules/operations/map/hooks/useDispatchFollowUp");
const { DispatchActionDialog } = await import("../src/modules/operations/dispatches/components/DispatchActionDialog");
const { DispatchVehicleChangeForm } = await import("../src/modules/operations/dispatches/components/DispatchVehicleChangeForm");
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const now = "2027-01-02T02:00:00.000Z";
const detail = (patch: Partial<DispatchDetail> = {}): DispatchDetail => ({ id: "d1", workOrderId: "w1", operatorUserId: "u1", status: "assigned", priority: "medium", towVehicleId: null, createdAt: now, updatedAt: now, timeline: [], ...patch });
const context: DispatchesApiContext = { tenantId: "org-example", permissions: ["field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign"] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json({ error: { code: "FIELD_DISPATCH_INVALID", reason } }, status);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

test("T-21 dois operadores: cada campo do snapshot impede gravar sobre estado velho", async () => {
  for (const patch of [{ status: "on_route" as const }, { operatorUserId: "u2" }, { towVehicleId: "v2" }, { updatedAt: "2027-01-02T02:01:00.000Z" }]) {
    let writes = 0;
    globalThis.fetch = (async (_input, init) => {
      if (init?.method === "PATCH") writes++;
      return json({ data: detail(patch) });
    }) as typeof fetch;
    const writer = createMapDispatchActions({ context, onChanged() {} });
    const request = { status: "on_route" as const, observation: "Texto digitado" };
    const result = await writer.changeStatus(detail(), request);
    assert.equal(result.kind, "stale"); assert.equal(writes, 0);
    assert.deepEqual(request, { status: "on_route", observation: "Texto digitado" });
    if (result.kind === "stale") assert.equal(result.fresh.updatedAt, detail(patch).updatedAt);
  }
});

test("T-21 releitura falha, 403 e 404: nada grava", async () => {
  for (const status of [403, 404, 503]) {
    let writes = 0;
    globalThis.fetch = (async (_input, init) => { if (init?.method === "PATCH") writes++; return refuse(status, "not_found"); }) as typeof fetch;
    const writer = createMapDispatchActions({ context, onChanged() {} });
    assert.equal((await writer.changeStatus(detail(), { status: "on_route" })).kind, "refused");
    assert.equal(writes, 0);
  }
});

test("T-21 403/409/422 relêem, mantêm motivo próprio e não repetem PATCH", async () => {
  for (const [status, reason, message] of [[403, "not_assigned_to_actor", /próprio técnico/], [409, "terminal_dispatch", /encerrado/], [422, "tow_vehicle_unavailable", /viatura/]] as const) {
    const methods: string[] = [];
    let refreshed = 0;
    globalThis.fetch = (async (_input, init) => {
      const method = init?.method ?? "GET"; methods.push(method);
      return method === "PATCH" ? refuse(status, reason) : json({ data: detail() });
    }) as typeof fetch;
    const writer = createMapDispatchActions({ context, onChanged() { refreshed++; } });
    const result = await writer.changeStatus(detail(), { status: "on_route" });
    assert.equal(result.kind, "refused");
    assert.match(result.kind === "refused" ? result.message! : "", message);
    assert.deepEqual(methods, ["GET", "PATCH", "GET"]); assert.equal(refreshed, 1);
  }
});

test("T-21 active_dispatch_exists mostra o despacho da outra pessoa", async () => {
  let posts = 0;
  globalThis.fetch = (async (_input, init) => {
    if (init?.method === "POST") { posts++; return refuse(409, "active_dispatch_exists"); }
    return json({ data: posts ? [detail({ operatorUserId: "u2" })] : [] });
  }) as typeof fetch;
  const writer = createMapDispatchActions({ context, onChanged() {} });
  const result = await writer.confirmDispatch({ workOrderId: "w1", operatorUserId: "u1" });
  assert.equal(posts, 1); assert.equal(result.kind, "stale");
  assert.equal(result.kind === "stale" && result.fresh.operatorUserId, "u2");
});

test("T-21 queda depois do PATCH: relê o efeito; sem efeito retorna unconfirmed", async () => {
  for (const committed of [true, false]) {
    let sent = false;
    let writes = 0;
    globalThis.fetch = (async (_input, init) => {
      if (init?.method === "PATCH") { writes++; sent = true; throw new TypeError("connection lost"); }
      return json({ data: detail({ status: committed && sent ? "on_route" : "assigned" }) });
    }) as typeof fetch;
    const writer = createMapDispatchActions({ context, onChanged() {} });
    const result = await writer.changeStatus(detail(), { status: "on_route" });
    assert.equal(result.kind, committed ? "ok" : "unconfirmed"); assert.equal(writes, 1);
    if (result.kind === "ok") assert.equal(result.recovered, true);
  }
});

test("T-21 callback de atualização que falha não desfaz sucesso confirmado", async () => {
  let calls = 0;
  globalThis.fetch = (async (_input, init) => { calls++; return json({ data: detail({ status: init?.method === "PATCH" ? "on_route" : "assigned" }) }); }) as typeof fetch;
  const writer = createMapDispatchActions({ context, onChanged() { throw new Error("refresh failed"); } });
  assert.equal((await writer.changeStatus(detail(), { status: "on_route" })).kind, "ok");
  assert.equal(calls, 2);
});

test("T-20/T-21 hook no StrictMode: trava, resultado e troca de contexto durante releitura", async () => {
  let hook!: ReturnType<typeof useMapDispatchActions>;
  function Harness({ ctx }: { ctx: DispatchesApiContext }) { hook = useMapDispatchActions({ context: ctx, viewerUserId: "u1", onChanged() {} }); return null; }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const read = deferred<Response>(); const started = deferred<void>();
  let writes = 0;
  globalThis.fetch = (async (_input, init) => {
    if (init?.method === "PATCH") { writes++; return json({ data: detail({ status: "on_route" }) }); }
    started.resolve(); return read.promise;
  }) as typeof fetch;
  try {
    await act(async () => root.render(h(StrictMode, null, h(Harness, { ctx: context }))));
    let first!: Promise<Awaited<ReturnType<typeof hook.changeStatus>>>;
    await act(async () => { first = hook.changeStatus(detail(), { status: "on_route" }); await started.promise; });
    assert.equal(hook.pending, true);
    assert.equal((await hook.changeStatus(detail(), { status: "on_route" })).kind, "busy");
    await act(async () => root.render(h(StrictMode, null, h(Harness, { ctx: { ...context, tenantId: "org-next" } }))));
    await act(async () => { read.resolve(json({ data: detail() })); await first; });
    assert.equal(writes, 0); assert.equal(hook.pending, false); assert.equal(hook.result, null);
    globalThis.fetch = (async (_input, init) => json({ data: detail({ status: init?.method === "PATCH" ? "on_route" : "assigned" }) })) as typeof fetch;
    await act(async () => { assert.equal((await hook.changeStatus(detail(), { status: "on_route" })).kind, "ok"); });
    const latestResult = () => hook.result;
    assert.equal(latestResult()?.kind, "ok");
  } finally { await act(async () => root.unmount()); dom.doc.body.removeChild(container); }
});

test("T-14/T-21 acompanhamento: resposta velha não substitui detalhe novo; 403 apaga o detalhe", async () => {
  let hook!: ReturnType<typeof useDispatchFollowUp>;
  const requests: ReturnType<typeof deferred<Response>>[] = [];
  globalThis.fetch = (async (input) => {
    if (String(input).includes("/field-events/stream")) return refuse(503, "unavailable");
    const read = deferred<Response>(); requests.push(read); return read.promise;
  }) as typeof fetch;
  function Harness({ updatedAt }: { updatedAt: string }) { hook = useDispatchFollowUp({ context, dispatchId: "d1", updatedAt }); return null; }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(Harness, { updatedAt: "first" })));
    await act(async () => root.render(h(Harness, { updatedAt: "second" })));
    assert.equal(requests.length, 2);
    await act(async () => { requests[1]!.resolve(json({ data: detail({ status: "on_route", onRouteAt: now }) })); });
    assert.equal(hook.detail?.status, "on_route");
    await act(async () => { requests[0]!.resolve(json({ data: detail() })); });
    assert.equal(hook.detail?.status, "on_route");
    let refresh!: Promise<void>;
    await act(async () => { refresh = hook.refresh(); });
    await act(async () => { requests[2]!.resolve(refuse(403, "permission_required")); await refresh; });
    assert.equal(hook.detail, null); assert.match(hook.problem!, /permissão/);
  } finally { await act(async () => root.unmount()); dom.doc.body.removeChild(container); }
});

test("T-26 diálogo gravando: um envio, campos travados e Escape consumido sem fechar", async () => {
  const gate = deferred<void>();
  let writes = 0; let closes = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(DispatchActionDialog, { title: "Confirmar despacho", close() { closes++; }, issue: null,
      children: h("input", { defaultValue: "Digitado" }), submit: async () => { writes++; await gate.promise; }, submitLabel: "Salvar", busyLabel: "Salvando", blocked: false, landscape: true })));
    const save = elements(container, el => el.localName === "button" && el.textContent === "Salvar")[0]!;
    await act(async () => { save.click(); save.click(); });
    assert.equal(writes, 1);
    assert.equal(propsOf(elements(container, el => el.localName === "fieldset")[0]!).disabled, true);
    let prevented = false; let stopped = false;
    const escape = { key: "Escape", preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } };
    for (const listener of dom.doc.listeners.get("keydown") ?? []) listener(escape);
    assert.equal(closes, 0); assert.equal(prevented, true); assert.equal(stopped, true);
    await act(async () => gate.resolve());
    for (const listener of dom.doc.listeners.get("keydown") ?? []) listener(escape);
    assert.equal(closes, 1);
  } finally { gate.resolve(); await act(async () => root.unmount()); dom.doc.body.removeChild(container); }
});

test("T-18 viatura: chegada durante confirmação bloqueia PATCH e mantém janela e escolha", async () => {
  let arrived = false; let writes = 0;
  globalThis.fetch = (async (input, init) => {
    if (String(input).includes("/vehicle-assignments")) return json({ items: [{ id: "v2", plate: "AAA0A00", model: "Viatura exemplo", holder: null }] });
    if (init?.method === "PATCH") writes++;
    return json({ data: detail({ status: arrived ? "arrived" : "assigned" }) });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(DispatchVehicleChangeForm, { context, dispatchId: "d1", onChanged() {} })));
    const opener = elements(container, el => el.localName === "button" && el.textContent === "Trocar viatura deste chamado")[0]!;
    assert.equal(Boolean(propsOf(opener).disabled), false);
    await act(async () => opener.click());
    const select = elements(container, el => el.localName === "select")[0]!;
    await act(async () => { (propsOf(select).onChange as (event: { target: { value: string } }) => void)({ target: { value: "v2" } }); });
    arrived = true;
    await act(async () => elements(container, el => el.localName === "button" && el.textContent === "Salvar viatura")[0]!.click());
    assert.equal(writes, 0);
    assert.match(container.textContent, /Atendimento iniciado/);
    assert.ok(elements(container, el => el.getAttribute("role") === "dialog").length);
    assert.equal(propsOf(select).value, "v2");
  } finally { await act(async () => root.unmount()); dom.doc.body.removeChild(container); }
});

test("T-21 viatura conserva snapshot da abertura quando o pai atualiza durante a confirmação", async () => {
  let writes = 0;
  const fresh = detail({ operatorUserId: "u2", updatedAt: "2027-01-02T02:01:00.000Z" });
  globalThis.fetch = (async (input, init) => {
    if (String(input).includes("vehicle-assignments")) return json({ items: [{ id: "v2", plate: "AAA0A00", model: "Exemplo", holder: null }] });
    if (init?.method === "PATCH") writes++;
    return json({ data: fresh });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const render = (currentDispatch: DispatchDetail) => root.render(h(DispatchVehicleChangeForm, { context, dispatchId: "d1", currentDispatch, onChanged() {} }));
  try {
    await act(async () => render(detail()));
    await act(async () => elements(container, el => el.localName === "button" && el.textContent === "Trocar viatura deste chamado")[0]!.click());
    const select = elements(container, el => el.localName === "select")[0]!;
    await act(async () => { (propsOf(select).onChange as (event: { target: { value: string } }) => void)({ target: { value: "v2" } }); });
    await act(async () => render(fresh));
    await act(async () => elements(container, el => el.localName === "button" && el.textContent === "Salvar viatura")[0]!.click());
    assert.equal(writes, 0);
    assert.match(container.textContent, /Atualizado por outra pessoa/);
    assert.equal(propsOf(select).value, "v2");
  } finally { await act(async () => root.unmount()); dom.doc.body.removeChild(container); }
});
