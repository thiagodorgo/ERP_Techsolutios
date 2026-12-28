import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { ServicosPage } = await import("../src/modules/registry/service-catalog/pages/ServicosPage");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;

const old = {
  id: "service-1", name: "Guincho antigo", category: null, serviceType: "reboque", pricingMode: null, isVehicleService: null,
  basePrice: null, status: "active", isActive: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};

test("reativar serviço antigo incompleto diz o que falta e abre a edição", async () => {
  const previous = globalThis.fetch;
  const patches: Record<string, unknown>[] = [];
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "PATCH") {
      patches.push(JSON.parse(String(init.body)));
      return Response.json({ error: { code: "SERVICE_CATALOG_INVALID", reason: "service_incomplete" } }, { status: 422 });
    }
    return Response.json({ items: [old], data: [old], pagination: { limit: 100, offset: 0, total: 1 } });
  };
  const permissions = ["service_catalog:read", "service_catalog:update"];
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "tenant-test", role: "Gestor Operacional", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ServicosPage)))))));
    await settle();
    // A ação fica no detalhe da linha.
    await act(async () => elements(container, (el) => el.getAttribute("data-row-key") === "service-1")[0]!.click());
    const button = elements(container, (el) => el.getAttribute("aria-label") === "Reativar Guincho antigo")[0];
    assert.ok(button, text(container));
    await act(async () => button.click());
    await settle();
    assert.deepEqual(patches, [{ isActive: true }]);
    assert.doesNotMatch(text(container), /Tente novamente\./);
    assert.match(text(container), /Para reativar, complete: categoria, forma de preço, se é de veículo\. Depois salve\./);
    const active = elements(container, (el) => el.localName === "input" && propsOf(el).type === "checkbox");
    assert.ok(active.some((el) => Boolean(propsOf(el).checked)), "a edição já abre com o serviço marcado como ativo");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = previous;
  }
});
