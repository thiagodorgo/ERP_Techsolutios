import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO · F2 (CA-09) — tabela de preço do pátio: digitado no pátio A, trocado para o B, o campo
// vem vazio e o pedido leva só o B. A tela é montada SEM o `RecordBoundary` do layout de propósito: quem separa os
// registros aqui é a chave do próprio painel. Só a rede é dublada.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useNavigate } = await import("react-router-dom");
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

test("[CA-09] tabela de preço: preenchida no pátio A, no B o campo vem vazio e o pedido leva só o B", async () => {
  const permissions = ["yard:read", "price_tables:read", "price_tables:create"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions, enabledModules: [], scope: "tenant" }),
  );

  let go!: (path: string) => void;
  function Navigator() {
    go = useNavigate();
    return null;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const tree = h(Routes, null, h(Route, { path: "/patios/patios/:yardId", element: h(PatioDetailPage) }));
  const input = () => {
    const found = elements(dom.doc.body, (el) => el.localName === "input" && String(propsOf(el).placeholder ?? "").startsWith("Ex.: CARRO"));
    assert.equal(found.length, 1, "um só campo de tipo de veículo");
    return found[0]!;
  };
  const type = async (el: MiniDomElement, value: string) => {
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    await settle();
  };
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/patios/patio-a"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(React.Fragment, null, h(Navigator), tree)))))));
    await settle();
    assert.match(text(dom.doc.body), /Pátio Alfa/);
    await type(input(), "MOTO DO A");

    await act(async () => go("/patios/patios/patio-b"));
    await settle();
    assert.match(text(dom.doc.body), /Pátio Beta/);
    assert.equal(propsOf(input()).value, "", "o texto do pátio A não aparece no B");

    await type(input(), "CARRO DO B");
    const add = elements(dom.doc.body, (el) => el.localName === "button" && text(el).trim() === "Planilha");
    await act(async () => add[0]!.click());
    await settle();
    assert.deepEqual(
      calls.filter((call) => call.method === "POST").map((call) => [call.body?.yardId, call.body?.vehicleCategory]),
      [["patio-b", "CARRO DO B"]],
    );
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
