import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M10-02c — em Despachos, os chamados das autoridades aceitos e ainda sem guincho. O alarme de chamado novo é do Console
// (leg-m09-06c-dispatch-alarm); aqui se prova que esta tela não toca nada.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

let sounds = 0;
(dom.win as unknown as { AudioContext: unknown }).AudioContext = class { constructor() { sounds += 1; } };

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { OperationsDispatchesPage } = await import("../src/modules/operations/dispatches/pages/OperationsDispatchesPage");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 12; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const AT = "2026-12-20T12:00:00.000Z";
const call = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, plate: `TST${n}A00`, vehicleModel: "Sedan", vehicleColor: "Prata", status: "RECEIVED", pendingFields: [], hasNewInfo: false,
  joinedCount: 0, requestedAt: AT, receivedAt: AT, updatedAt: AT, authorityName: "Órgão Sintético", yardId: "y1", yardName: "Pátio Norte", workOrderId: `os-${n}`, ...extra,
});
const place = (id: string, userId: string, name: string, status: string) => ({
  id, operatorId: `op-${id}`, userId, displayName: name, status, latitude: -22.9, longitude: -43.2, capturedAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
});

const server = {
  calls: [call(1), call(2)] as ReturnType<typeof call>[],
  listStatus: 200,
  locationStatus: 200,
  writeStatus: 200,
  held: null as Promise<void> | null,
  seen: [] as { method: string; url: string; body: Record<string, unknown> | null }[],
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  server.seen.push({ method, url, body });
  if (method === "POST" && /\/operations\/dispatches$/.test(url)) {
    if (server.held) await server.held;
    if (server.writeStatus !== 200) return json(server.writeStatus, { error: { code: "X", message: "corpo cru" } });
    server.calls = server.calls.filter((item) => item.workOrderId !== body!.workOrderId); // quem tira o chamado da lista é o servidor
    return json(200, { data: { id: "d-1", ...body, createdAt: AT, updatedAt: AT } });
  }
  if (url.includes("/authority-removals?")) {
    return server.listStatus === 200 ? json(200, { data: server.calls, pagination: { total: server.calls.length, limit: 200, offset: 0 } }) : json(server.listStatus, { error: { message: "x" } });
  }
  if (url.includes("/field-locations/latest")) {
    return server.locationStatus === 200 ? json(200, { items: [place("a", "u-ocupado", "Técnico Um", "in_service"), place("b", "u-livre", "Técnico Dois", "available")] }) : json(server.locationStatus, {});
  }
  if (url.includes("/operations/dispatches")) return json(200, { items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  if (url.includes("/work-orders")) return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  return json(404, {});
}) as typeof fetch;

const READ = ["field_dispatch:read", "work_orders:read", "authority_removals:read"];
const ALL = [...READ, "field_dispatch:create", "field_location:read"];

async function mount(permissions: string[] = ALL) {
  Object.assign(server, { calls: [call(1), call(2)], locationStatus: 200, writeStatus: 200, held: null, seen: [] });
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-despachos", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/operations/dispatches"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(OperationsDispatchesPage))))) as never);
  });
  await settle();
  const button = (name: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === name)[0];
  const rows = () => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null);
  const fire = async (el: MiniDomElement | undefined, handler: string, event: object = {}) => {
    assert.ok(el, `elemento ausente (${handler})`);
    await act(async () => { (propsOf(el)[handler] as (event: unknown) => void)({ stopPropagation() {}, preventDefault() {}, ...event }); });
    await settle();
  };
  return {
    container, button, rows, fire,
    panel: () => elements(container, (el) => el.getAttribute("data-block") === "removals-without-truck")[0],
    details: () => elements(container, (el) => el.getAttribute("data-detalhe-chamado") !== null),
    options: () => elements(container, (el) => el.localName === "option").map((el) => [el.getAttribute("value") ?? String(propsOf(el).value ?? ""), text(el)]),
    select: () => elements(container, (el) => el.localName === "select")[0],
    writes: () => server.seen.filter((item) => item.method === "POST"),
    tick: async () => { await act(async () => { for (const interval of [...dom.intervals]) interval.fn(); }); await settle(); },
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

test("T-02C-03 o chamado aceito sem guincho é uma linha sem botão, que abre um detalhe por vez", async () => {
  const tela = await mount();
  assert.ok(server.seen.some((item) => /\/authority-removals\?.*status=RECEIVED/.test(item.url)));
  assert.equal(tela.rows().length, 2);
  assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0));
  await tela.fire(tela.rows()[0], "onKeyDown", { key: "Enter" });
  await tela.fire(tela.rows()[1], "onClick");
  assert.equal(tela.details().length, 1);
  assert.match(text(tela.details()[0]!), /TST2A00/);
  assert.doesNotMatch(text(tela.container), /RECEIVED|os-2|u-livre|-22\.9/, "sem termo interno, identificador ou posição");
  await tela.unmount();
});

test("T-02C-07 designar chama a rota de despacho uma vez, e só a resposta do servidor tira o chamado da lista", async () => {
  const tela = await mount();
  await tela.fire(tela.rows()[0], "onClick");
  assert.deepEqual(tela.options().map(([value]) => value), ["", "u-livre", "u-ocupado"], "disponível primeiro");
  assert.equal(propsOf(tela.button("Designar guincho")!).disabled, true);
  await tela.fire(tela.select(), "onChange", { target: { value: "u-livre" } });

  server.writeStatus = 409;
  await tela.fire(tela.button("Designar guincho"), "onClick");
  assert.match(text(tela.container), /não permite esta alteração/);
  assert.doesNotMatch(text(tela.container), /Guincho designado|corpo cru/);
  assert.equal(tela.rows().length, 2, "a recusa não tira o chamado");

  server.writeStatus = 200;
  let release = () => {};
  server.held = new Promise((resolve) => { release = () => resolve(); });
  await act(async () => {
    const click = propsOf(tela.button("Designar guincho")!).onClick as () => void;
    click();
    click();
  });
  assert.equal(tela.rows().length, 2, "antes da resposta nada muda");
  release();
  await settle();
  assert.equal(tela.writes().length, 2, "a recusa e o clique duplo");
  assert.deepEqual([tela.writes()[1]!.body!.workOrderId, tela.writes()[1]!.body!.operatorUserId, tela.writes()[1]!.body!.status], ["os-1", "u-livre", "assigned"]);
  assert.equal(tela.writes()[0]!.body!.idempotencyKey, tela.writes()[1]!.body!.idempotencyKey, "a nova tentativa usa a mesma chave");
  assert.equal(tela.rows().length, 1);
  assert.match(text(tela.container), /Guincho designado: Técnico Dois/);
  await tela.unmount();
});

test("T-02C-04 cada permissão mostra só o que o servidor deixa, e cada estado tem a sua mensagem", async () => {
  const semChave = await mount(["field_dispatch:read", "field_dispatch:create"]);
  assert.equal(semChave.panel(), undefined);
  assert.ok(!server.seen.some((item) => item.url.includes("authority-removals")));
  await semChave.unmount();

  const leitura = await mount(READ);
  await leitura.fire(leitura.rows()[0], "onClick");
  assert.equal(leitura.button("Designar guincho"), undefined);
  assert.ok(!server.seen.some((item) => item.url.includes("field-locations")));
  await leitura.unmount();

  const semEquipe = await mount([...READ, "field_dispatch:create"]);
  await semEquipe.fire(semEquipe.rows()[0], "onClick");
  assert.equal(semEquipe.button("Designar guincho"), undefined);
  assert.match(text(semEquipe.details()[0]!), /não vê a equipe em campo/);
  await semEquipe.unmount();

  const queda = await mount();
  server.locationStatus = 500;
  await queda.fire(queda.rows()[0], "onClick");
  assert.match(text(queda.details()[0]!), /Não foi possível carregar os técnicos/);
  server.listStatus = 500;
  await queda.tick();
  assert.match(text(queda.panel()!), /desatualizad/i);
  assert.equal(queda.rows().length, 2, "a falha de fundo mantém a lista");
  server.listStatus = 403;
  await queda.tick();
  assert.equal(queda.rows().length, 0);
  assert.match(text(queda.panel()!), /Sem permissão para ver os chamados/);
  await queda.unmount();

  server.listStatus = 500;
  const erro = await mount();
  assert.match(text(erro.panel()!), /Não foi possível carregar os chamados/);
  assert.doesNotMatch(text(erro.panel()!), /já têm guincho/, "falha não vira lista vazia");
  server.listStatus = 200;
  server.calls = [];
  await erro.fire(elements(erro.panel()!, (el) => el.localName === "button")[0], "onClick");
  assert.match(text(erro.panel()!), /Todos os chamados aceitos já têm guincho/);
  await erro.unmount();
});

test("T-02C-05 o som de chamado novo é só do Console: aqui chamado que chega não toca nem consulta a preferência", async () => {
  const tela = await mount();
  server.calls = [call(3), ...server.calls];
  await tela.tick();
  assert.equal(tela.rows().length, 3);
  assert.equal(sounds, 0);
  assert.ok(!server.seen.some((item) => item.url.includes("/preferences")));
  await tela.unmount();
});
