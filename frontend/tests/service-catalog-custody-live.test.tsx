import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";
import type { ServiceItem } from "../src/modules/registry/service-catalog/service-catalog.types";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { ServiceFormModal } = await import("../src/modules/registry/service-catalog/components/ServiceFormModal");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;
const item: ServiceItem = {
  id: "service-1", name: "Guincho", description: null, category: "Remoção", serviceType: "reboque",
  requiresDestination: false, estimatedDurationMinutes: null, basePrice: null, pricingMode: "on_estimate", isVehicleService: true,
  custodyProfileId: "existing", custodyProfileName: "Perfil existente", status: "active", isActive: true,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};
const context = { token: "test-token", tenantId: "tenant-test" };

async function mount(permissions: string[]) {
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "tenant-test", role: "Gestor Operacional", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(ServiceFormModal, { service: item, context, onClose: () => {}, onSaved: () => {} }),
    ))));
  });
  return { container, async close() { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

for (const status of [403, 500]) {
  test(`modal mostra erro ${status}, permite tentar novamente e escolher perfil 101`, async () => {
    const previous = globalThis.fetch;
    let failed = false;
    let sent: Record<string, unknown> | undefined;
    globalThis.fetch = async (input, init) => {
      if (String(input).includes("/jurisdiction-profiles")) {
        if (!failed) { failed = true; return Response.json({ error: { reason: "unavailable" } }, { status }); }
        const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset") ?? "0");
        const items = Array.from({ length: offset === 0 ? 100 : 1 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(offset + i + 1).padStart(12, "0")}`, name: `Perfil ${offset + i + 1}`, active: true }));
        return Response.json({ items, pagination: { limit: 100, offset, total: 101 } });
      }
      sent = JSON.parse(String(init?.body));
      return Response.json({ data: item });
    };
    const view = await mount(["service_catalog:update", "jurisdiction:read"]);
    try {
      assert.match(text(view.container), /Não foi possível carregar os perfis de custódia/);
      assert.doesNotMatch(text(view.container), /Não abre custódia/);
      const retry = elements(view.container, (el) => el.localName === "button" && text(el).includes("Tentar novamente"))[0];
      assert.ok(retry);
      await act(async () => retry.click());
      const select = elements(view.container, (el) => el.localName === "select" && el.getAttribute("id") === "service-field-custody")[0];
      assert.ok(select);
      assert.ok(select.options.some((option) => text(option) === "Perfil 101"));
      await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value: "00000000-0000-4000-8000-000000000101" } }));
      const form = elements(view.container, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }));
      assert.equal(sent?.custodyProfileId, "00000000-0000-4000-8000-000000000101");
    } finally { await view.close(); globalThis.fetch = previous; }
  });
}

test("sem jurisdiction:read oculta seletor e preserva vínculo ao editar", async () => {
  const previous = globalThis.fetch;
  const calls: string[] = [];
  let sent: Record<string, unknown> | undefined;
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    sent = JSON.parse(String(init?.body));
    return Response.json({ data: item });
  };
  const view = await mount(["service_catalog:update"]);
  try {
    assert.equal(elements(view.container, (el) => el.getAttribute("id") === "service-field-custody").length, 0);
    const form = elements(view.container, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }));
    assert.equal(calls.length, 1);
    assert.equal(Object.hasOwn(sent ?? {}, "custodyProfileId"), false);
  } finally { await view.close(); globalThis.fetch = previous; }
});

test("falha dos perfis não impede editar serviço existente sem mexer no vínculo", async () => {
  const previous = globalThis.fetch;
  let sent: Record<string, unknown> | undefined;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/jurisdiction-profiles")) return Response.json({ error: { reason: "unavailable" } }, { status: 500 });
    sent = JSON.parse(String(init?.body));
    return Response.json({ data: item });
  };
  const view = await mount(["service_catalog:update", "jurisdiction:read"]);
  try {
    const save = elements(view.container, (el) => el.localName === "button" && text(el).includes("Salvar alterações"))[0]!;
    assert.equal(Boolean(propsOf(save).disabled), false);
    const form = elements(view.container, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }));
    assert.ok(sent);
    assert.equal(Object.hasOwn(sent, "custodyProfileId"), false);
  } finally { await view.close(); globalThis.fetch = previous; }
});
