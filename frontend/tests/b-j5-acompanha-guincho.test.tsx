import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-J5 F2 — acompanhar o guincho no detalhe do despacho: o gesto pede as duas permissões, a posição é só a do aplicativo,
// atualiza ao vivo, cai para a consulta de 30 s e limpa tudo ao fechar ou ao terminar.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { OperationsDispatchesPage } = await import("../src/modules/operations/dispatches/pages/OperationsDispatchesPage");

const session = mockSessionForEmail("gestor.web@techsolutions.example");
const NOW = new Date().toISOString();
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const dispatch = (status = "on_route") => ({ id: "d1", workOrderId: "w1", workOrderCode: "OS-1", operatorUserId: "u-motorista", status, priority: "medium", createdAt: NOW, updatedAt: `${NOW}` });
const location = (source: string, latitude: number, recordedAt = NOW) => ({ id: `l-${source}`, operatorUserId: "u-motorista", source, latitude, longitude: -46.6, recordedAt, receivedAt: recordedAt });

async function settle() {
  for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

type Server = { status: string; locations: unknown[]; locationStatus: number; live: boolean; calls: string[] };

async function mount(permissions = ["field_dispatch:read", "field_location:read", "work_orders:read"], start: Partial<Server> = {}) {
  const server: Server = { status: "on_route", locations: [location("mobile", -23.5)], locationStatus: 200, live: false, calls: [], ...start };
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...session, user: { ...session.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    server.calls.push(url.split("?")[0]!);
    if (url.startsWith("/operations/field-events/stream")) {
      if (!server.live) return json(503, {});
      return new Response(new ReadableStream({ start(controller) { init?.signal?.addEventListener("abort", () => controller.close()); } }), { status: 200 });
    }
    if (url.startsWith("/field-locations/latest")) return json(server.locationStatus, { data: server.locations });
    if (url.startsWith("/work-orders/w1")) return json(200, { data: { id: "w1", code: "OS-1", title: "Remoção", status: "assigned", priority: "medium", serviceLatitude: -23.55, serviceLongitude: -46.6 } });
    if (url.startsWith("/operations/dispatches/d1")) return json(200, { data: { ...dispatch(server.status), timeline: [] } });
    if (url.startsWith("/operations/dispatches")) return json(200, { data: [dispatch(server.status)], pagination: { limit: 100, offset: 0, total: 1 } });
    return json(404, {});
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/operations/dispatches?dispatchId=d1"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(OperationsDispatchesPage)))))));
  await settle();
  const running = () => dom.intervals.filter((interval) => interval.fn && interval.ms === 30_000);
  return {
    container,
    server,
    consultas: () => server.calls.filter((path) => path === "/field-locations/latest").length,
    running,
    tick: async () => { await act(async () => { for (const interval of running()) interval.fn!(); }); await settle(); },
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const panel = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("aria-label") === "Acompanhar guincho" && el.localName === "section")[0];
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => el.click());
  await settle();
}

test("T-J5-05 o gesto só aparece com as duas permissões", async () => {
  for (const permissions of [["field_dispatch:read"], ["field_location:read"]]) {
    const view = await mount(permissions);
    try {
      assert.equal(button(view.container, "Acompanhar guincho"), undefined);
      assert.equal(view.consultas(), 0);
    } finally { await view.unmount(); }
  }
  const view = await mount();
  try {
    assert.ok(button(view.container, "Acompanhar guincho"));
    assert.equal(view.consultas(), 0, "só consulta depois do gesto");
  } finally { await view.unmount(); }
});

test("posição do aplicativo com distância em linha reta e minutos sem trânsito; o ponto do rastreador fica fora", async () => {
  const view = await mount(undefined, { locations: [location("traccar", -20), location("mobile", -23.5)] });
  try {
    await press(button(view.container, "Acompanhar guincho"));
    assert.match(text(panel(view.container)!), /~5\.6 km \(linha reta\)/);
    assert.match(text(panel(view.container)!), /estimado, sem trânsito/);
    assert.match(text(panel(view.container)!), /Aparelho do motorista/);
  } finally { await view.unmount(); }
  const only = await mount(undefined, { locations: [location("traccar", -20)] });
  try {
    await press(button(only.container, "Acompanhar guincho"));
    assert.match(text(panel(only.container)!), /Posição indisponível/);
    assert.doesNotMatch(text(panel(only.container)!), /km/);
  } finally { await only.unmount(); }
});

test("sem permissão de OS não lê o local do atendimento; posição velha é dita", async () => {
  const view = await mount(["field_dispatch:read", "field_location:read"], { locations: [location("mobile", -23.5, new Date(Date.now() - 20 * 60_000).toISOString())] });
  try {
    await press(button(view.container, "Acompanhar guincho"));
    assert.equal(view.server.calls.filter((path) => path.startsWith("/work-orders/")).length, 0);
    assert.match(text(panel(view.container)!), /não vê o local do atendimento/);
    assert.match(text(panel(view.container)!), /há mais de 15 minutos/);
  } finally { await view.unmount(); }
});

test("T-J5-07 sem tempo real consulta a cada 30 s; com tempo real não usa o relógio", async () => {
  const view = await mount();
  try {
    await press(button(view.container, "Acompanhar guincho"));
    const before = view.consultas();
    await view.tick();
    assert.equal(view.consultas(), before + 1);
    assert.match(text(panel(view.container)!), /a cada 30 segundos/);
  } finally { await view.unmount(); }
  const live = await mount(undefined, { live: true });
  try {
    const semPainel = live.running().length;
    await press(button(live.container, "Acompanhar guincho"));
    assert.match(text(panel(live.container)!), /Atualizando ao vivo/);
    assert.equal(live.running().length, semPainel, "ao vivo não usa relógio");
  } finally { await live.unmount(); }
});

test("T-J5-08 fechar o painel encerra o relógio; despacho encerrado tira o gesto e o painel", async () => {
  const view = await mount();
  try {
    await press(button(view.container, "Acompanhar guincho"));
    assert.ok(view.running().length >= 1);
    const open = view.running().length;
    await press(button(view.container, "Acompanhar guincho"));
    assert.equal(panel(view.container), undefined);
    assert.equal(view.running().length, open - 1);
    const before = view.consultas();
    await view.tick();
    assert.equal(view.consultas(), before);
  } finally { await view.unmount(); }
  const done = await mount(undefined, { status: "completed" });
  try {
    assert.equal(button(done.container, "Acompanhar guincho"), undefined);
  } finally { await done.unmount(); }
});

test("recusa do servidor vira acesso não permitido; falha sem dado oferece tentar de novo", async () => {
  const refused = await mount(undefined, { locationStatus: 403 });
  try {
    await press(button(refused.container, "Acompanhar guincho"));
    assert.match(text(panel(refused.container)!), /não permite ver a posição/);
    const before = refused.consultas();
    await refused.tick();
    assert.equal(refused.consultas(), before);
  } finally { await refused.unmount(); }
  const failed = await mount(undefined, { locationStatus: 500 });
  try {
    await press(button(failed.container, "Acompanhar guincho"));
    assert.match(text(panel(failed.container)!), /Não foi possível consultar a posição/);
    failed.server.locationStatus = 200;
    await press(button(panel(failed.container)!, "Tentar novamente"));
    assert.match(text(panel(failed.container)!), /Posição enviada em/);
  } finally { await failed.unmount(); }
});
