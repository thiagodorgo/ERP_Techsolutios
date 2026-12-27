import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TarifasPage } = await import("../src/modules/registry/tariffs/pages/TarifasPage");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;

const base = { priceTableId: "pt-1", unitPrice: 10, currency: "BRL", serviceCatalogId: null, customerId: null, isActive: true, createdAt: "2026-01-01T00:00:00Z" };
const items = [
  { ...base, id: "t-todos", origin: "Marcada para todos", appliesToAllServices: true, legacyAllServices: false },
  { ...base, id: "t-antiga", origin: "Antiga sem escolha", appliesToAllServices: false, legacyAllServices: true },
];

test("lista de tarifas: só quem marcou é 'Todos os serviços'; a antiga sem escolha é 'A completar'", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) =>
    Response.json(String(input).includes("/tariffs") ? { items, pagination: { limit: 100, offset: 0, total: items.length } } : { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  const permissions = ["tariffs:read"];
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "tenant-test", role: "Gestor Operacional", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(TarifasPage)))))));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const rows = elements(container, (el) => el.localName === "tr").map((row) => text(row));
    const row = (origin: string) => rows.find((value) => value.includes(origin)) ?? assert.fail(`linha ${origin}: ${text(container)}`);
    assert.match(row("Marcada para todos"), /Todos os serviços/);
    assert.match(row("Antiga sem escolha"), /A completar/);
    assert.doesNotMatch(row("Antiga sem escolha"), /Todos os serviços/);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = previous;
  }
});
