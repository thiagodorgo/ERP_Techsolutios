import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// J1-TELASC G1 — tabela de preço do pátio: sair com texto digitado pergunta antes de descartar; o que escapa da
// pergunta (voltar do navegador) fica como rascunho do pátio de origem e nunca aparece nem grava no outro. Só a rede é
// dublada.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Link, Route, Routes, useNavigate, useLocation } = await import("react-router-dom");
const { PatioDetailPage } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

type Call = { readonly method: string; readonly path: string; readonly body: Record<string, unknown> | null };
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
  const call: Call = { method: init?.method ?? "GET", path: url.pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
  calls.push(call);
  const yard = /^\/yards\/(patio-[ab])$/.exec(url.pathname)?.[1];
  if (yard) return json(200, { data: { id: yard, name: yard === "patio-a" ? "Pátio Alfa" : "Pátio Beta" } });
  if (url.pathname === "/price-tables/yard-sheets" && call.method === "POST") return json(201, { data: { id: "plan-1", yardId: call.body?.yardId, vehicleCategory: call.body?.vehicleCategory } });
  return json(200, { items: [], pagination: { limit: 200, offset: 0, total: 0 } });
}) as typeof fetch;

const permissions = ["yard:read", "price_tables:read", "price_tables:create"];

async function montar() {
  dom.storage.clear();
  calls.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions, enabledModules: [], scope: "tenant" }),
  );
  let go!: (path: string | number) => void;
  let path = "";
  function Harness() {
    const navigate = useNavigate();
    go = (to) => void (typeof to === "number" ? navigate(to) : navigate(to));
    path = useLocation().pathname;
    return h(Link, { to: "/patios/patios/patio-b" }, "Ir ao Beta");
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const tree = h(Routes, null, h(Route, { path: "/patios/patios/:yardId", element: h(PatioDetailPage) }));
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/patios/patio-a"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(React.Fragment, null, h(Harness), tree)))))));
  await settle();
  const field = (start: string) => elements(dom.doc.body, (el) => el.localName === "input" && String(propsOf(el).placeholder ?? "").startsWith(start))[0]!;
  const type = async (el: MiniDomElement, value: string) => {
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    await settle();
  };
  const button = (label: string) => elements(dom.doc.body, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const press = async (label: string) => {
    const found = button(label);
    assert.ok(found, `botão "${label}"`);
    await act(async () => found.click());
    await settle();
  };
  // O clique do navegador: primeiro os ouvintes do documento (captura); só segue para o link se ninguém barrar.
  const clickLink = async (label: string) => {
    const anchor = elements(dom.doc.body, (el) => el.localName === "a" && text(el).includes(label))[0]!;
    let barred = false;
    const event = { type: "click", button: 0, defaultPrevented: false, target: anchor, preventDefault: () => void (barred = true), stopPropagation() {} };
    await act(async () => {
      for (const listener of (dom.doc as unknown as { listeners: Map<string, Set<(e: unknown) => void>> }).listeners.get("click") ?? []) listener(event);
      if (!barred) (propsOf(anchor).onClick as (e: unknown) => void)({ ...event, currentTarget: anchor });
    });
    await settle();
  };
  const goTo = async (to: string) => {
    await act(async () => go(to));
    await settle();
  };
  const close = async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  };
  return { field, type, button, press, clickLink, goTo, close, path: () => path };
}

test("trocar de pátio por link com texto digitado pergunta; continuar mantém pátio e texto", async () => {
  const tela = await montar();
  try {
    await tela.type(tela.field("Ex.: CARRO"), "MOTO DO A");
    await tela.clickLink("Ir ao Beta");
    assert.match(text(dom.doc.body), /ainda não foi salvo/);
    assert.equal(tela.path(), "/patios/patios/patio-a");
    await tela.press("Continuar aqui");
    assert.equal(tela.path(), "/patios/patios/patio-a");
    assert.equal(propsOf(tela.field("Ex.: CARRO")).value, "MOTO DO A");
    await tela.clickLink("Ir ao Beta");
    await tela.press("Descartar");
    assert.equal(tela.path(), "/patios/patios/patio-b");
    assert.equal(propsOf(tela.field("Ex.: CARRO")).value, "");
    await tela.goTo("/patios/patios/patio-a");
    assert.equal(propsOf(tela.field("Ex.: CARRO")).value, "", "descartado não volta");
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  } finally {
    await tela.close();
  }
});

test("sem texto digitado, o link segue direto", async () => {
  const tela = await montar();
  try {
    await tela.clickLink("Ir ao Beta");
    assert.equal(tela.path(), "/patios/patios/patio-b");
    assert.equal(tela.button("Descartar"), undefined);
  } finally {
    await tela.close();
  }
});

test("saída que não passa por link guarda o rascunho do pátio de origem, sem levar ao outro", async () => {
  const tela = await montar();
  try {
    await tela.type(tela.field("Ex.: CARRO"), "MOTO DO A");
    await tela.goTo("/patios/patios/patio-b");
    assert.equal(propsOf(tela.field("Ex.: CARRO")).value, "");
    await tela.goTo("/patios/patios/patio-a");
    assert.equal(propsOf(tela.field("Ex.: CARRO")).value, "MOTO DO A");
    assert.match(text(dom.doc.body), /ainda não foi salvo/);
    assert.equal(calls.filter((call) => call.method === "POST").length, 0);
  } finally {
    await tela.close();
  }
});
