import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, serialize } from "./helpers/mini-dom";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc, intervals } = installMiniDom();
let responseStatus = 200;
const EVENTS = [{ id: "audit-demo", action: "auth.login.success", actor_user_id: "actor-demo", timestamp: "2026-06-01T12:00:00Z" }];
async function montar(path = "/audit") {
  responseStatus = 200; intervals.length = 0;
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: EVENTS }), { status: responseStatus, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { AuditTenantPage } = await import("../src/modules/audit/pages/AuditTenantPage");
  const permissions = ["audit.read"];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: "ten-demo", tenantName: "Organização sintética", tenantStatus: "active", branchId: "branch-demo", branchName: "Filial", role: "Gestor Operacional", permissions, enabledModules: [], scope: "branch" }));
  const container = doc.createElement("div"); doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><AuditTenantPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>); });
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return { container, settle, refresh: async (status: number) => { responseStatus = status; await act(async () => { for (const interval of intervals) interval.fn?.(); }); await settle(); }, close: async () => { await act(async () => root.unmount()); doc.body.removeChild(container); } };
}

const eventRows = (container: Parameters<typeof elements>[0]) => elements(container, (e) => ((e.getAttribute("class") ?? "").includes("pat-table__row pat-audit-grid") || e.getAttribute("data-row-key") === "audit-demo") && e.getAttribute("aria-hidden") !== "true");
test("auditoria: atualização indisponível conserva a última leitura com aviso", async () => {
  const view = await montar();
  try {
    assert.equal(eventRows(view.container).length, 1);
    await view.refresh(500);
    assert.equal(eventRows(view.container).length, 1, "falha de atualização conserva o evento carregado");
    assert.match(serialize(view.container), /Dados desatualizados/);
  } finally { await view.close(); }
});
test("auditoria: recusa usa o estado sem acesso e retira os eventos", async () => {
  const view = await montar();
  try {
    assert.equal(eventRows(view.container).length, 1);
    await view.refresh(403);
    assert.equal(eventRows(view.container).length, 0);
    assert.equal(elements(view.container, (e) => e.getAttribute("data-state") === "forbidden").length, 1);
  } finally { await view.close(); }
});

test("auditoria: indicadores filtram a lista e a linha leva as ações para o detalhe", async () => {
  const view = await montar();
  try {
    const row = eventRows(view.container)[0]!;
    assert.equal(elements(row, (e) => e.localName === "button").length, 0);
    await act(async () => row.click()); await view.settle();
    assert.ok(elements(view.container, (e) => e.localName === "button" && e.textContent.includes("Ver só os eventos deste usuário")).length > 0);
    const ended = elements(view.container, (e) => e.localName === "button" && e.textContent.includes("Sessões encerradas"))[0]!;
    assert.ok(ended); await act(async () => ended.click()); await view.settle();
    assert.equal(eventRows(view.container).length, 0);
    assert.match(serialize(view.container), /Filtro: Sessões encerradas/);
    const all = elements(view.container, (e) => e.localName === "button" && e.textContent.includes("Eventos no período"))[0]!;
    await act(async () => all.click()); await view.settle();
    assert.equal(eventRows(view.container).length, 1);
  } finally { await view.close(); }
});
