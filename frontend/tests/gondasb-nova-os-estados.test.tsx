import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, serialize } from "./helpers/mini-dom";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc, intervals } = installMiniDom();
let responseStatus = 200;
const EVENTS = [{ id: "audit-demo", action: "auth.login.success", actor_user_id: "actor-demo", timestamp: "2026-06-01T12:00:00Z" }];
async function montar(permissions: string[], path = "/work-orders/new") {
  responseStatus = 200; intervals.length = 0;
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: EVENTS }), { status: responseStatus, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { WorkOrderCreatePage } = await import("../src/modules/work-orders/pages/WorkOrderCreatePage");
  
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: "ten-demo", tenantName: "Organização sintética", tenantStatus: "active", branchId: "branch-demo", branchName: "Filial", role: "Gestor Operacional", permissions, enabledModules: [], scope: "branch" }));
  const container = doc.createElement("div"); doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><WorkOrderCreatePage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>); });
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return { container, settle, refresh: async (status: number) => { responseStatus = status; await act(async () => { for (const interval of intervals) interval.fn?.(); }); await settle(); }, close: async () => { await act(async () => root.unmount()); doc.body.removeChild(container); } };
}


test("nova OS: a rede de segurança usa a mesma chave da rota", async () => {
  const denied = await montar([]);
  try {
    assert.equal(elements(denied.container, (e) => e.getAttribute("data-state") === "forbidden").length, 1);
    assert.equal(elements(denied.container, (e) => e.localName === "form").length, 0);
  } finally { await denied.close(); }
  const granted = await montar(["work_orders:create"]);
  try {
    assert.equal(elements(granted.container, (e) => e.getAttribute("data-state") === "forbidden").length, 0);
    assert.equal(elements(granted.container, (e) => e.localName === "form").length, 1);
  } finally { await granted.close(); }
});
