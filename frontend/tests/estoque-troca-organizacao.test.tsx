import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { EstoquePage } = await import("../src/modules/inventory/pages/EstoquePage");
const h = React.createElement;
const act = React.act;
const flush = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ctx = (id: string) => ({ tenantId: id, tenantName: id, tenantStatus: "active", role: "Gestor Operacional", permissions: [], enabledModules: [], scope: "tenant" });
const oldItem = { id: "a1", sku: "ANTIGO-A", name: "Item sigiloso A", unit: "un", saldo: 1, avgCost: 8765, purchasePrice: 8765, costsVisible: true };
const newItem = { id: "b1", sku: "NOVO-B", name: "Item B", unit: "un", saldo: 2, avgCost: null, costsVisible: false };
const ranking = { items: [{ id: "a1", sku: "ANTIGO-A", name: "Ranking sigiloso A", abcClass: "A", consumedQuantity: 1, consumedValue: 8765, position: 1 }] };

test("troca de organização descarta lista e ranking antigos chegando depois", async () => {
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-A")));
  setStoredAuthSession(mockSessionForEmail("gestor"));
  const delayed: Array<(response: Response) => void> = [];
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const org = (init?.headers as Record<string, string>)?.["X-Screen-Organization"];
    calls.push(`${org} ${url}`);
    if (url.includes("/inventory-items/consumption-ranking")) {
      if (org === "org-A") return new Promise<Response>((resolve) => delayed.push(() => resolve(json(ranking))));
      return json({ error: { code: "FORBIDDEN", message: "negado" } }, 403);
    }
    if (url.includes("/inventory-items?")) {
      if (org === "org-A") return new Promise<Response>((resolve) => delayed.push(() => resolve(json({ data: { items: [oldItem], costsVisible: true } }))));
      return json({ data: { items: [newItem], costsVisible: false } });
    }
    return json({ data: { items: [] }, items: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(EstoquePage)))))));
    await flush();
    assert.equal(delayed.length, 2, `requisições A: ${calls.join(", ")}`);
    await act(async () => { dom.win.dispatchEvent({ type: "storage", key: "erp-techsolutions.active-context", newValue: JSON.stringify(ctx("org-B")) } as never); });
    await flush();
    assert.match(text(container), /Item B/);
    assert.doesNotMatch(text(container), /Item sigiloso A|Ranking sigiloso A/);
    await act(async () => { for (const resolve of delayed) resolve(json({})); });
    await flush();
    assert.match(text(container), /Item B/);
    assert.doesNotMatch(text(container), /Item sigiloso A|Ranking sigiloso A|8\.765/);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = original;
  }
});

test("dados carregados de A desaparecem imediatamente enquanto B carrega", async () => {
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-A")));
  setStoredAuthSession(mockSessionForEmail("gestor"));
  const delayed: Array<() => void> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const org = (init?.headers as Record<string, string>)?.["X-Screen-Organization"];
    if (url.includes("/inventory-items/consumption-ranking")) return org === "org-A" ? json(ranking) : json({ error: { message: "negado" } }, 403);
    if (url.includes("/inventory-items?")) {
      if (org === "org-A") return json({ data: { items: [oldItem], costsVisible: true } });
      return new Promise<Response>((resolve) => delayed.push(() => resolve(json({ data: { items: [newItem], costsVisible: false } }))));
    }
    return json({ data: { items: [] }, items: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(EstoquePage)))))));
    await flush();
    assert.match(text(container), /Item sigiloso A/);
    assert.match(text(container), /Ranking sigiloso A/);
    await act(async () => { dom.win.dispatchEvent({ type: "storage", key: "erp-techsolutions.active-context", newValue: JSON.stringify(ctx("org-B")) } as never); });
    assert.doesNotMatch(text(container), /Item sigiloso A|Ranking sigiloso A|8\.765/);
    await flush();
    assert.equal(delayed.length, 1);
    await act(async () => delayed.forEach((resolve) => resolve()));
    await flush();
    assert.match(text(container), /Item B/);
    assert.doesNotMatch(text(container), /Item sigiloso A|Ranking sigiloso A|8\.765/);
  } finally { await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("detalhe descarta resposta atrasada da organização anterior", async () => {
  const { Routes, Route } = await import("react-router-dom");
  const { EstoqueDetailPage } = await import("../src/modules/inventory/pages/EstoqueDetailPage");
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-A")));
  setStoredAuthSession(mockSessionForEmail("gestor"));
  const delayed: Array<() => void> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    const org = (init?.headers as Record<string, string>)?.["X-Screen-Organization"];
    if (url.endsWith("/inventory-items/a1")) {
      if (org === "org-A") return new Promise<Response>((resolve) => delayed.push(() => resolve(json({ data: oldItem }))));
      return json({ data: { ...newItem, id: "a1" } });
    }
    return json({ data: { items: [] }, items: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    const page = h(Routes, null, h(Route, { path: "/inventory/:id", element: h(EstoqueDetailPage) }));
    await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/inventory/a1"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, page))))));
    await flush();
    assert.equal(delayed.length, 1);
    await act(async () => { dom.win.dispatchEvent({ type: "storage", key: "erp-techsolutions.active-context", newValue: JSON.stringify(ctx("org-B")) } as never); });
    await flush();
    assert.match(text(container), /Item B/);
    await act(async () => delayed.forEach((resolve) => resolve()));
    await flush();
    assert.match(text(container), /Item B/);
    assert.doesNotMatch(text(container), /Item sigiloso A|8\.765/);
  } finally { await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("modal não oferece ações de custo quando lista nega mesmo se item afirmar true", async () => {
  const { InventoryItemFormModal } = await import("../src/modules/inventory/components/InventoryItemFormModal");
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-B")));
  const session = mockSessionForEmail("gestor");
  setStoredAuthSession({ ...session, user: { ...session.user, permissions: [...session.user.permissions, "stock_movements:create" as never] } });
  const original = globalThis.fetch;
  globalThis.fetch = (async () => json({ data: { items: [] }, items: [] })) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    const item = { ...oldItem, minQuantity: 0, maxQuantity: null, abcClass: null, leadTimeDays: null, safetyStock: null, reorderPoint: null, needsReorder: false, belowMin: false, isFuel: false, itemType: "product", salePrice: null, description: null, isActive: true, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
    const modal = h(InventoryItemFormModal, { item: item as never, context: {}, costsVisible: false, onClose: () => {}, onSaved: () => {} });
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, modal))))));
    const tab = elements(container, (el) => el.localName === "button" && text(el).trim() === "Movimentação")[0];
    assert.ok(tab);
    await act(async () => (propsOf(tab).onClick as () => void)());
    await flush();
    assert.match(text(container), /Entrada/);
    assert.doesNotMatch(text(container), /Vincular|Desvincular|Saída/);
  } finally { await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("durante atualização pendente não são mostrados valor e ações de custo", async () => {
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-A")));
  const session = mockSessionForEmail("gestor");
  setStoredAuthSession({ ...session, user: { ...session.user, permissions: [...session.user.permissions, "inventory_items:update" as never] } });
  const pending: Array<() => void> = [];
  let lists = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes("/inventory-items/consumption-ranking")) return json(ranking);
    if (url.includes("/inventory-items?")) {
      lists++;
      if (lists === 1) return json({ data: { items: [oldItem], costsVisible: true } });
      return new Promise<Response>((resolve) => pending.push(() => resolve(json({ data: { items: [oldItem], costsVisible: true } }))));
    }
    return json({ data: { items: [] }, items: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(EstoquePage)))))));
    await flush();
    assert.match(text(container), /Recalcular ABC/);
    assert.match(text(container), /8\.765/);
    const interval = dom.intervals.findLast((i) => i.fn && i.ms === 30000);
    assert.ok(interval?.fn);
    await act(async () => interval.fn?.());
    await flush();
    assert.equal(pending.length, 1);
    assert.doesNotMatch(text(container), /Recalcular ABC|8\.765|Ranking sigiloso A/);
    await act(async () => pending.forEach((resolve) => resolve()));
    await flush();
    assert.match(text(container), /Recalcular ABC/);
  } finally { await act(async () => root.unmount()); globalThis.fetch = original; }
});

test("sinal da lista verdadeiro não autoriza valor de item sem sinal próprio", async () => {
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(ctx("org-A")));
  setStoredAuthSession(mockSessionForEmail("gestor"));
  const original = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes("/inventory-items/consumption-ranking")) return json({ items: [] });
    if (url.includes("/inventory-items?")) {
      const { costsVisible: _omit, ...unknownItem } = oldItem;
      return json({ data: { items: [unknownItem], costsVisible: true } });
    }
    return json({ data: { items: [] }, items: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(EstoquePage)))))));
    await flush();
    assert.match(text(container), /Item sigiloso A/);
    assert.doesNotMatch(text(container), /8\.765/);
  } finally { await act(async () => root.unmount()); globalThis.fetch = original; }
});
