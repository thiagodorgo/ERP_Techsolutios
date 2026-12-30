import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, serialize } from "./helpers/mini-dom";
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { doc } = installMiniDom();
const tabela = { id: "table-demo", name: "Tabela sintética", description: "Valores de demonstração", currency: "BRL", version: 1, validFrom: null, validTo: null, status: "published", isActive: true, scope: null, vehicleCategory: null, createdAt: "2026-06-01T12:00:00Z" };
async function montar(path = "/patios/tarifas") {
  globalThis.fetch = (async () => new Response(JSON.stringify({ items: [tabela], pagination: { total: 1, limit: 100, offset: 0 } }), { headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { TabelasValoresPage } = await import("../src/modules/registry/price-tables/pages/TabelasValoresPage");
  const permissions = ["price_tables:read", "price_tables:update"];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: "ten-demo", tenantName: "Organização sintética", tenantStatus: "active", branchId: "branch-demo", branchName: "Filial", role: "Gestor Operacional", permissions, enabledModules: [], scope: "branch" }));
  const container = doc.createElement("div"); doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><TabelasValoresPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>); });
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await settle();
  return { container, settle, close: async () => { await act(async () => root.unmount()); doc.body.removeChild(container); } };
}
test("pátio: busca somente na barra lateral e resultado abre o detalhe", async () => {
  const view = await montar();
  try {
    assert.equal(elements(view.container, (e) => e.localName === "input" && e.getAttribute("placeholder")?.startsWith("Buscar por nome") === true).length, 0);
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const found = await findPaletteItems("sintética");
    assert.equal(found.length, 1);
    await act(async () => found[0]!.open()); await view.settle();
    assert.match(serialize(view.container), /pat-ab-detail-content/);
  } finally { await view.close(); }
});
test("pátio: Editar e Arquivar conservam as classes visuais do sistema", async () => {
  const view = await montar();
  try {
    const row = elements(view.container, (e) => e.getAttribute("data-row-key") === tabela.id)[0]!;
    assert.ok(row); await act(async () => row.click()); await view.settle();
    for (const label of ["Editar", "Arquivar"]) {
      const button = elements(view.container, (e) => e.localName === "button" && e.getAttribute("aria-label") === `${label} ${tabela.name}`)[0]!;
      assert.ok(button);
      assert.match(button.getAttribute("class") ?? "", /\bui-button\b/);
      assert.match(button.getAttribute("class") ?? "", /pat-price-tables-touch-target/);
    }
  } finally { await view.close(); }
});
