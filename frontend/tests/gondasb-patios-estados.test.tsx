import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, serialize } from "./helpers/mini-dom";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc, intervals } = installMiniDom();
let responseStatus = 200;
const YARD = { id: "yard-demo", name: "Pátio sintético", active: true, timezone: "America/Sao_Paulo", capacity: 30 };
async function montar(items = [YARD], path = "/patios/patios") {
  responseStatus = 200; intervals.length = 0;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input), "http://example.test");
    const catalog = url.pathname.endsWith("/yards");
    return new Response(JSON.stringify(catalog ? { data: items, pagination: { limit: 2000, offset: 0, total: items.length } } : { data: [] }), { status: catalog ? responseStatus : 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");
  const permissions = ["yard:read"];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: "ten-demo", tenantName: "Organização sintética", tenantStatus: "active", branchId: "branch-demo", branchName: "Filial", role: "Gestor Operacional", permissions, enabledModules: [], scope: "branch" }));
  const container = doc.createElement("div"); doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><PatiosPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>); });
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return { container, settle, refresh: async (status: number) => { responseStatus = status; await act(async () => { for (const interval of intervals) interval.fn?.(); }); await settle(); }, close: async () => { await act(async () => root.unmount()); doc.body.removeChild(container); } };
}


const rows = (container: Parameters<typeof elements>[0]) => elements(container, (e) => e.getAttribute("data-row-key") === "yard-demo");
test("pátios: indisponibilidade preserva a leitura e informa sua hora", async () => {
  const view = await montar();
  try {
    assert.equal(rows(view.container).length, 1);
    await view.refresh(500);
    assert.equal(rows(view.container).length, 1);
    assert.match(serialize(view.container), /Dados desatualizados/);
  } finally { await view.close(); }
});
test("pátios: recusa apaga o catálogo e usa o painel sem acesso", async () => {
  const view = await montar();
  try {
    assert.equal(rows(view.container).length, 1);
    await view.refresh(403);
    assert.equal(rows(view.container).length, 0);
    assert.equal(elements(view.container, (e) => e.getAttribute("data-state") === "forbidden").length, 1);
    assert.doesNotMatch(serialize(view.container), /Pátio sintético|Dados desatualizados/);
    await view.refresh(500);
    assert.equal(rows(view.container).length, 0);
    assert.doesNotMatch(serialize(view.container), /Pátio sintético|Dados desatualizados/);
  } finally { await view.close(); }
});

test("pátios: vazio confirmado é diferente de falha e de carga", async () => {
  const view = await montar([]);
  try {
    assert.equal(rows(view.container).length, 0);
    assert.equal(elements(view.container, (e) => e.getAttribute("data-state") === "empty").length, 1);
    assert.doesNotMatch(serialize(view.container), /Dados desatualizados|Não foi possível carregar os pátios/);
  } finally { await view.close(); }
});
