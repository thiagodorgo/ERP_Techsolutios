import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, serialize } from "./helpers/mini-dom";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc, intervals } = installMiniDom();
let responseStatus = 200;
const ORGANIZATIONS = [3, 5].map((count, index) => ({ id: `yard-${index}`, name: `Pátio ${index + 1}`, finance: { status: "sem_permissao", summary: null, receivedVariationPct: null, paidVariationPct: null }, operations: { status: "sem_permissao", summary: null }, staff: { status: "ok", summary: { activeUsers: count, byProfile: [], inServiceNow: 1 } } }));
const SCOPE = { inGroup: true, overLimit: false, omittedCount: 0, organizations: ORGANIZATIONS.map(({ id, name }) => ({ id, name, finance: false, operations: false, staff: true })) };
const SUMMARY = { generatedAt: "2026-06-01T12:00:00Z", coverage: { complete: true, included: 2, failed: [], reason: null, withoutAccess: [] }, consolidated: null, organizations: ORGANIZATIONS };
async function montar(path = "/group") {
  responseStatus = 200; intervals.length = 0;
  globalThis.fetch = (async (input) => new Response(JSON.stringify({ data: String(input).includes("/scope") ? SCOPE : SUMMARY }), { status: responseStatus, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { GroupPanelPage } = await import("../src/modules/group-panel/pages/GroupPanelPage");
  const permissions = ["audit.read"];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: "ten-demo", tenantName: "Organização sintética", tenantStatus: "active", branchId: "branch-demo", branchName: "Filial", role: "Gestor Operacional", permissions, enabledModules: [], scope: "branch" }));
  const container = doc.createElement("div"); doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><GroupPanelPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>); });
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return { container, settle, refresh: async (status: number) => { responseStatus = status; await act(async () => { for (const interval of intervals) interval.fn?.(); }); await settle(); }, close: async () => { await act(async () => root.unmount()); doc.body.removeChild(container); } };
}


test("grupo: quatro cartões e todos os outros recortes continuam ordenando a lista", async () => {
  const view = await montar();
  try {
    assert.equal(elements(view.container, (e) => (e.getAttribute("class") ?? "").includes("pat-kpi--clickable")).length, 4);
    const staff = elements(view.container, (e) => e.localName === "button" && (e.getAttribute("aria-label") ?? "").startsWith("Funcionários:"))[0]!;
    assert.ok(staff);
    await act(async () => staff.click()); await view.settle();
    assert.equal(staff.getAttribute("aria-pressed"), "true");
    const rows = elements(view.container, (e) => e.localName === "tr" && e.getAttribute("data-row-key") !== null);
    assert.equal(rows[0]?.getAttribute("data-row-key"), "yard-1");
  } finally { await view.close(); }
});
