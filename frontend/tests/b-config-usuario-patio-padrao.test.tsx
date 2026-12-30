import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CONFIGURACOES-USUARIO (d2) — o pátio padrão: gravado na preferência da pessoa e lido pelas listas do dia a dia. O
// filtro explícito (endereço ou escolha à mão, inclusive "Todos os pátios") vence, e o padrão nunca amplia o alcance.
process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "America/Sao_Paulo";

const dom = installMiniDom();
Object.assign(globalThis, {
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});

const NORTE = "11111111-1111-4111-8111-000000000001";
const CENTRO = "11111111-1111-4111-8111-000000000002";
const FORA = "11111111-1111-4111-8111-000000000009";
const yard = (id: string, name: string) => ({ id, name, active: true, createdAt: "2026-01-01T00:00:00.000Z" });

const process1 = (id: string, yardId: string) => ({
  id, vehiclePlate: "ABC1D23", vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", restrictionAlerts: [], vehicleUnidentified: false,
  yardId, profileId: "prof-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento", enteredAt: "2026-10-01T12:00:00.000Z", releasedAt: null,
  originAuthority: "Departamento de Trânsito", custodySeqHead: 1, createdAt: "2026-10-01T12:00:00.000Z", delivery: null,
});

let preferences: Record<string, unknown> = {};
let organizationWide = false;
let yardsReply: readonly unknown[] = [];
let lists: URLSearchParams[] = [];
let reviews: URLSearchParams[] = [];
let patches: unknown[] = [];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const menu = fixtureMenuResponse(input, init.method);
  if (menu) return menu;
  const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
  if (url.pathname === "/me/account") {
    return json(200, { data: { name: "Marina Exemplo", email: "marina@exemplo.invalid", nickname: null, hasPhoto: false, access: { organizationWide, yards: organizationWide ? [] : [{ id: NORTE, name: "Pátio Norte" }] } } });
  }
  if (url.pathname === "/me/preferences") {
    if (init.method === "PATCH") {
      const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
      patches.push(patch);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete preferences[key];
        else preferences[key] = value;
      }
    }
    return json(200, { data: { ...preferences } });
  }
  if (url.pathname === "/yards") return json(200, { items: yardsReply, pagination: { limit: 100, offset: 0, total: yardsReply.length } });
  if (url.pathname === "/impound-processes") {
    lists.push(url.searchParams);
    // A fila de Liberações é filtrada no servidor: o dublê devolve só o pátio pedido.
    if (url.searchParams.get("release_queue") === "true") {
      const asked = url.searchParams.get("yard_id");
      const items = [process1("proc-1", NORTE), process1("proc-2", CENTRO)].filter((item) => !asked || item.yardId === asked);
      return json(200, { items, pagination: { limit: 25, offset: 0, total: items.length }, queueTotals: [] });
    }
    return json(200, { items: [process1("proc-1", NORTE), process1("proc-2", CENTRO)], pagination: { limit: 25, offset: 0, total: 2 } });
  }
  if (url.pathname === "/impound-inspection-review") {
    reviews.push(url.searchParams);
    const slice = (yardId: string, yardName: string) => ({ yardId, yardName, total: 1, complete: 0 });
    return json(200, {
      items: [], pagination: { limit: 20, offset: 0, total: 0 }, filter: "all", truncated: false, generatedAt: "2026-12-04T12:00:00.000Z",
      summary: { total: 2, withoutEntryPhotos: 0, inspectionIncomplete: 0, withoutRemovalDocument: 0, complete: 0 },
      byYard: [slice(NORTE, "Pátio Norte"), slice(CENTRO, "Pátio Centro")],
    });
  }
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { setDefaultYard } = await import("../src/modules/account/default-yard");
const { AppShell } = await import("../src/layouts/AppShell");
const { AccountSettingsPage } = await import("../src/modules/account/pages/AccountSettingsPage");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { ExitQueueScreen } = await import("../src/modules/patios/processes/pages/ExitQueueScreen");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { ConferenciaVistoriasPage } = await import("../src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { Route, Routes } = await import("react-router-dom");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 2))));
};
const OWNER = "pessoa-1:org-1";
const PERMISSIONS = ["impound:read", "impound:transition", "impound:update", "impound:inspect", "yard:read", "screen:patios.processes"];

let search = "";
function Probe() {
  search = useLocation().search;
  return null;
}

async function mount(element: unknown, path = "/lista") {
  dom.storage.clear();
  lists = [];
  reviews = [];
  patches = [];
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant!, id: "org-1" }, user: { ...mockSession.user, id: "pessoa-1", roles: ["Super Admin"], permissions: [...PERMISSIONS] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização Exemplo", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: PERMISSIONS, enabledModules: ["dashboard", "patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Probe), element as never)))) as never));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); } };
}

function seed(saved: string | undefined, yards = [yard(NORTE, "Pátio Norte"), yard(CENTRO, "Pátio Centro")]) {
  yardsReply = yards;
  organizationWide = false;
  setDefaultYard(OWNER, undefined);
  setDefaultYard(OWNER, saved);
}

const yardSelect = (root: MiniDomElement) => elements(root, (el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && /^Todos os (meus )?pátios$/.test(text(option))).length > 0)[0];
async function choose(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo de pátio não encontrado");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "botão não encontrado");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ button: 0, preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
}
const button = (root: MiniDomElement, label: RegExp) => elements(root, (el) => el.localName === "button" && label.test(`${el.getAttribute("aria-label") ?? ""} ${text(el)}`))[0];
const lastList = () => lists.filter((params) => params.get("limit") !== "1").at(-1)!;

test("Processos abre no pátio padrão, com o pátio à vista e os cartões no mesmo recorte", async () => {
  seed(NORTE);
  const view = await mount(h(ProcessosPage));
  try {
    assert.equal(lastList().get("yard_id"), NORTE);
    assert.equal(propsOf(yardSelect(view.container)).value, NORTE, "o filtro aparece escolhido na lista");
    const counts = lists.filter((params) => params.get("limit") === "1").slice(-5);
    assert.ok(counts.length > 0 && counts.every((params) => params.get("yard_id") === NORTE), "o número do cartão conta o pátio da lista");
  } finally {
    await view.unmount();
  }
});

test("o filtro explícito vence: endereço com pátio, endereço com outro filtro e \"Todos os pátios\"", async () => {
  seed(NORTE);
  for (const [path, expected] of [[`/lista?patio=${CENTRO}`, CENTRO], ["/lista?q=ABC", null], ["/lista?patio=todos", null]] as const) {
    const view = await mount(h(ProcessosPage), path);
    try {
      assert.equal(lastList().get("yard_id"), expected, path);
    } finally {
      await view.unmount();
    }
  }
  const view = await mount(h(ProcessosPage));
  try {
    await choose(yardSelect(view.container), "");
    assert.equal(lastList().get("yard_id"), null, "o padrão não volta por cima da escolha");
    assert.equal(search, "?patio=todos", "voltar da ficha mantém todos os pátios");
  } finally {
    await view.unmount();
  }
});

test("o padrão não amplia o alcance: pátio fora da lista da pessoa, de outra pessoa ou de outra organização não vale", async () => {
  for (const apply of [() => seed(FORA), () => { seed(undefined); setDefaultYard("pessoa-2:org-1", NORTE); }, () => { seed(undefined); setDefaultYard("pessoa-1:org-2", NORTE); }]) {
    apply();
    const view = await mount(h(ProcessosPage));
    try {
      assert.ok(lists.length > 0 && lists.every((params) => params.get("yard_id") === null));
    } finally {
      await view.unmount();
    }
  }
});

test("Ordens judiciais, Outros destinos, Liberações e Conferência abrem no pátio padrão e deixam tirar", async () => {
  for (const queue of ["judicial", "other_destinations"] as const) {
    seed(NORTE);
    const view = await mount(h(ExitQueueScreen, { queue }));
    try {
      assert.equal(lastList().get("yard_id"), NORTE, queue);
      await choose(yardSelect(view.container), "");
      assert.equal(lastList().get("yard_id"), null, queue);
    } finally {
      await view.unmount();
    }
  }
  seed(NORTE);
  const releases = await mount(h(LiberacoesPage));
  try {
    const rows = () => elements(releases.container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).length;
    const clear = () => button(releases.container, /(Tirar|Limpar|Remover).*filtro/i);
    assert.equal(rows(), 1, "só o processo do pátio padrão");
    await press(clear());
    assert.equal(rows(), 2, "sem o filtro, a fila inteira da pessoa");
  } finally {
    await releases.unmount();
  }
  const review = await mount(h(ConferenciaVistoriasPage));
  try {
    assert.equal(reviews.at(-1)!.get("yard_id"), NORTE);
    await press(button(review.container, /Tirar o filtro do pátio/));
    assert.equal(reviews.at(-1)!.get("yard_id"), null);
  } finally {
    await review.unmount();
  }
});

test("Minhas configurações grava, desfaz e entrega o pátio padrão às listas", async () => {
  seed(undefined);
  preferences = {};
  const shell = (page: unknown) => h(Routes, null, h(Route, { element: h(AppShell) }, h(Route, { path: "*", element: page as never })));
  const settings = await mount(shell(h(AccountSettingsPage, { initialSection: "trabalho" })), "/minhas-configuracoes");
  try {
    const options = elements(yardSelect(settings.container)!, (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options, ["Todos os meus pátios", "Pátio Norte"], "só os pátios do alcance da pessoa");
    await choose(yardSelect(settings.container), NORTE);
    await press(button(settings.container, /^\s*Salvar$/));
    assert.deepEqual(patches, [{ defaultYard: NORTE }], "manda só o que mudou");
  } finally {
    await settings.unmount();
  }
  const list = await mount(shell(h(ProcessosPage)), "/patios/processos");
  try {
    assert.equal(lastList().get("yard_id"), NORTE, "o shell entrega a preferência à lista");
  } finally {
    await list.unmount();
  }
  const again = await mount(shell(h(AccountSettingsPage, { initialSection: "trabalho" })), "/minhas-configuracoes");
  try {
    await choose(yardSelect(again.container), "");
    await press(button(again.container, /^\s*Salvar$/));
    assert.deepEqual(patches, [{ defaultYard: null }], "voltar a todos apaga a escolha");
  } finally {
    await again.unmount();
  }
});

test("quem alcança a organização inteira escolhe entre todos os pátios cadastrados", async () => {
  seed(undefined);
  organizationWide = true;
  preferences = {};
  const view = await mount(h(AccountSettingsPage, { initialSection: "trabalho" }));
  try {
    const options = elements(yardSelect(view.container)!, (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options, ["Todos os meus pátios", "Pátio Norte", "Pátio Centro"]);
  } finally {
    await view.unmount();
  }
});
