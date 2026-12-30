import assert from "node:assert/strict";
import { fixtureMenuResponse } from "./helpers/fixture-menu";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-OPERACAO-PATIO (F3) — a recusa por tela aparece com o motivo na página, inclusive quando o serviço a engole,
// e a vistoria que não pôde ser lida não passa por vistoria que não existe. Shell real, cliente HTTP real, fetch dublado.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useNavigate } = await import("react-router-dom");
const { AppShell } = await import("../src/layouts/AppShell");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ApiError, apiRequest } = await import("../src/services/api/client");
const { partLabel } = await import("../src/services/api/screen-refusal");
const { useProcessDossie } = await import("../src/modules/patios/processes/useProcessDossie");
type ProcessDossie = import("../src/modules/patios/processes/useProcessDossie").ProcessDossie;

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void>) => Promise<void> }).act;
const PROCESS = "0b0e7c1e-0000-4000-8000-000000000001";
const DOSSIE = `/patios/processos/${PROCESS}`;
const TECHNICAL = /screen|permission|\/api|impound|403|FORBIDDEN|release|tenant|Sessão expirada/i;

type Reply = { status: number; body: unknown };
const refusal: Reply = { status: 403, body: { error: { code: "FORBIDDEN", reason: "screen_permission_required", message: "A classified screen permission is required for this operation." } } };
let answer: (method: string, path: string) => Reply = () => ({ status: 200, body: { data: [], items: [], total: 0 } });
globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
  const menu = fixtureMenuResponse(input, init?.method);
  if (menu) return menu;
  const { status, body } = answer(init?.method ?? "GET", String(input).replace(/^.*\/api\/v1/, ""));
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

function setPage(path: string): void {
  (dom.win as { location: { pathname: string } }).location.pathname = path;
}

let dossie: ProcessDossie | undefined;
function DossieProbe() {
  dossie = useProcessDossie(PROCESS);
  return h("p", { "data-vistoria": dossie.inspectionUnread ? "nao-lida" : dossie.inspection ? "lida" : "nao-existe" });
}
let go: (path: string) => void = () => undefined;
function Navigator() {
  const navigate = useNavigate();
  go = (path) => { setPage(path); navigate(path); };
  return null;
}

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

async function withShell(path: string, run: (banner: () => string, root: MiniDomElement) => Promise<void>) {
  setPage(path);
  dom.storage.clear();
  const permissions = ["impound:read"];
  setStoredAuthSession({ ...mockSession, tenant: { id: "org-exemplo", name: "Organização Exemplo" }, user: { ...mockSession.user, roles: ["tenant_admin"], permissions } } as typeof mockSession);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-exemplo", tenantName: "Organização Exemplo", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "tenant_admin", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  const page = (element: unknown) => h(Routes, null, h(Route, { element: h(AppShell) }, h(Route, { path: DOSSIE, element: element as never }), h(Route, { path: "*", element: h("p", null, "conteúdo") })));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Navigator), page(h(DossieProbe)))))));
  });
  await settle();
  const banner = () => elements(container as MiniDomElement, (node) => node.getAttribute("data-state") === "screen-refusal").map((node) => text(node).trim()).join("¶");
  try {
    await run(banner, container as MiniDomElement);
  } finally {
    await act(async () => { root.unmount(); });
  }
}

const process200: Reply = {
  status: 200,
  body: { data: { id: PROCESS, status: "ACTIVE_CUSTODY", vehiclePlate: "ABC1D23", yardId: null, enteredAt: "2026-12-01T10:00:00.000Z" } },
};

test("T-TOP-06 recusa por tela aparece com o motivo e a vistoria não lida não vira inexistente", async () => {
  // 1) recusa por tela engolida pelo serviço: o motivo aparece, em português e sem termo técnico.
  answer = (_method, path) => (path === `/impound-processes/${PROCESS}` ? process200 : /\/(inspection|events)$/.test(path) ? refusal : { status: 200, body: { data: null, items: [] } });
  await withShell(DOSSIE, async (banner, root) => {
    assert.equal(dossie?.inspectionUnread, true);
    assert.equal(elements(root, (node) => node.getAttribute("data-vistoria") === "nao-lida").length, 1);
    const shown = banner();
    assert.match(shown, /o seu acesso não inclui .*a vistoria/);
    assert.match(shown, /o histórico do processo/);
    assert.match(shown, /Peça ao administrador\./);
    assert.match(shown, /Não foi possível ler a vistoria/);
    assert.doesNotMatch(shown, TECHNICAL);
    assert.equal(shown.includes("¶"), false, "uma faixa só por página");

    // 2) tentar de novo, já com a vistoria disponível (404 = não existe): o aviso de leitura some e o estado muda.
    answer = (_method, path) => (path === `/impound-processes/${PROCESS}` ? process200 : path.endsWith("/inspection") ? { status: 404, body: { error: { code: "X", reason: "not_found" } } } : { status: 200, body: { data: null, items: [] } });
    const retry = elements(root, (node) => node.localName === "button" && text(node).trim() === "Tentar de novo")[0];
    assert.ok(retry, "há como tentar de novo");
    await act(async () => { (propsOf(retry).onClick as () => void)(); });
    await settle();
    assert.equal(dossie?.inspectionUnread, false);
    assert.equal(dossie?.inspection, null);
    assert.doesNotMatch(banner(), /Não foi possível ler/);

    // 3) trocar de página limpa o aviso.
    await act(async () => { go("/patios/patios"); });
    await settle();
    assert.equal(banner(), "");
  });

  // 4) falha do servidor também não é "não existe", e não vira conversa sobre acesso.
  answer = (_method, path) => (path === `/impound-processes/${PROCESS}` ? process200 : path.endsWith("/inspection") ? { status: 500, body: {} } : { status: 200, body: { data: null, items: [] } });
  await withShell(DOSSIE, async (banner) => {
    assert.equal(dossie?.inspectionUnread, true);
    assert.match(banner(), /Não foi possível ler a vistoria/);
    assert.doesNotMatch(banner(), /o seu acesso/);
  });

  // 5) 404 desde o início: não existe, sem aviso.
  answer = (_method, path) => (path === `/impound-processes/${PROCESS}` ? process200 : path.endsWith("/inspection") ? { status: 404, body: {} } : { status: 200, body: { data: null, items: [] } });
  await withShell(DOSSIE, async (banner) => {
    assert.equal(dossie?.inspectionUnread, false);
    assert.equal(banner(), "");
  });
});

test("T-TOP-06 o erro continua subindo, a ação recusada é dita como ação, e o contador do menu não polui a página", async () => {
  answer = (_method, path) => (/release\/start|unread-count|approvals\/pending/.test(path) ? refusal : { status: 200, body: { data: null, items: [] } });
  await withShell("/patios/liberacoes", async (banner) => {
    let failure: unknown;
    await act(async () => {
      for (const path of ["/notifications/unread-count", "/approvals/pending"]) await apiRequest(path).catch(() => undefined);
    });
    assert.equal(banner(), "", "contador do menu não é parte desta tela");
    await act(async () => {
      for (let i = 0; i < 2; i += 1) failure = await apiRequest(`/impound-processes/${PROCESS}/release/start`, { method: "POST", body: {} }).catch((error: unknown) => error);
    });
    assert.ok(failure instanceof ApiError && failure.status === 403 && failure.reason === "screen_permission_required");
    assert.doesNotMatch(failure.safeMessage, TECHNICAL);
    assert.equal(banner(), "A ação não foi feita: o seu acesso não inclui a liberação do veículo. Peça ao administrador.");
  });

  // Recusa por falta de PERMISSÃO segue como era: sem faixa e com a mensagem de sempre.
  answer = () => ({ status: 403, body: { error: { code: "FORBIDDEN", reason: "permission_required" } } });
  await withShell("/patios/liberacoes", async (banner) => {
    let failure: unknown;
    await act(async () => { failure = await apiRequest("/yards").catch((error: unknown) => error); });
    assert.equal((failure as InstanceType<typeof ApiError>).safeMessage, "Sessão expirada ou sem permissão.");
    assert.equal(banner(), "");
  });
});

test("T-TOP-06 toda parte tem nome de negócio; a desconhecida não mostra a rota", () => {
  for (const path of ["/impound-processes/x/inspection", "/impound-processes/x/charges/settle", "/yards?limit=100", "/operator-profiles", "/algo-novo/123"]) {
    assert.doesNotMatch(partLabel(path), /[/:_]|impound|yard/);
  }
  assert.equal(partLabel("/algo-novo/123"), "uma parte desta tela");
});
