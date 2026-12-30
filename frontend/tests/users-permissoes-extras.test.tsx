import assert from "node:assert/strict";
import test from "node:test";
import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const permission = "auction:pickup_authorization_revoke";
const label = "Corrigir autorização de retirada do leilão";
const path = "/users/operador/permission-grants";
const permissions = ["users.read", "users.manage"];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json" },
});

async function mount(role: string, manageable: boolean | undefined, appearance = "A", activeGrant = false) {
  const tenantId = "org-teste";
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions, backendRoles: [role] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Administrador", permissions, enabledModules: ["users"], scope: "tenant",
  }));
  dom.storage.set(`techsol.aparencia.${tenantId}.${mockSession.user.id}`, JSON.stringify({ usuarios: appearance }));

  const posts: unknown[] = [];
  const deletes: unknown[] = [];
  const grants = [{ id: "outra", permission: "work_orders:create", effect: "allow",
    startsAt: "2025-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null }];
  if (activeGrant) grants.push({ ...grants[0], id: "correcao", permission });
  let reads = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (/^\/users(\?|$)/.test(url)) {
      const items = [{ id: "operador", name: "Operador", email: "operador@exemplo.invalid", roles: ["operator"],
        status: "active", manageable, createdAt: "2026-01-01T00:00:00.000Z" }];
      return json({ items, pagination: { limit: 200, offset: 0, total: 1 } });
    }
    if (url === path && init?.method === "GET") {
      reads++;
      return json({ data: grants });
    }
    if (url === path && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (!body.expiresAt) return json({ error: { reason: "allow_expiration_required", message: "Prazo exigido" } }, 400);
      const saved = { ...body, id: "correcao", startsAt: "2026-01-01T00:00:00.000Z", revokedAt: null };
      if (posts.length > 2) grants.push(saved);
      return json({ data: saved });
    }
    if (url === `${path}/correcao` && init?.method === "DELETE") {
      deletes.push(JSON.parse(String(init.body)));
      grants.splice(grants.findIndex((grant) => grant.id === "correcao"), 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Requisição inesperada: ${init?.method} ${url}`);
  };

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/users"] },
      h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
  });
  const [row] = elements(container, (el) => hasClass(el, "pat-ab-row"));
  assert.ok(row);
  await act(async () => row.click());
  assert.equal(row.getAttribute("aria-expanded"), "true");

  const buttons = (name: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === name);
  const click = async (name: string) => {
    const [button] = buttons(name);
    assert.ok(button, name);
    await act(async () => button.click());
  };
  const fill = async (type: string, value: string) => {
    const [input] = elements(container, (el) => el.localName === "input" && propsOf(el).type === type);
    assert.ok(input, type);
    const change = propsOf(input).onChange as (event: { target: { value: string } }) => void;
    await act(async () => change({ target: { value } }));
  };
  return {
    buttons, click, fill, posts, deletes, reads: () => reads, content: () => text(container),
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("P8 · só tenant_admin com alvo gerenciável vê Permissões extras nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"]) {
    for (const [role, manageable, count] of [
      ["tenant_admin", true, 1], ["manager", true, 0], ["super_admin", true, 0],
      ["tenant_admin", false, 0], ["tenant_admin", undefined, 0],
    ] as const) {
      const page = await mount(role, manageable, appearance);
      try {
        assert.equal(page.buttons("Permissões extras").length, count, `${appearance} · ${role} · ${manageable}`);
        assert.equal(page.reads(), 0);
      } finally {
        await page.unmount();
      }
    }
  }
});

test("[T-P11/J1-02] revoga concessão sem prazo só após confirmação com motivo e relê o servidor", async () => {
  const page = await mount("tenant_admin", true, "A", true);
  try {
    await page.click("Permissões extras");
    assert.match(page.content(), /Concessão ativa sem prazo/);
    await page.click("Revogar concessão");
    await page.click("Cancelar");
    assert.deepEqual(page.deletes, []);
    await page.click("Revogar concessão");
    await page.click("Confirmar revogação");
    assert.match(page.content(), /Informe o motivo/);
    assert.deepEqual(page.deletes, []);
    await page.fill("text", "  Fim da atribuição  ");
    await page.click("Confirmar revogação");
    assert.deepEqual(page.deletes, [{ reason: "Fim da atribuição" }]);
    assert.equal(page.reads(), 2);
    assert.match(page.content(), /Sem concessão ativa/);
    assert.equal(page.buttons("Revogar concessão").length, 0);
  } finally {
    await page.unmount();
  }
});

test("P8 · motivo obrigatório, prazo opcional, erro recuperável e confirmação pela leitura persistida", async () => {
  const page = await mount("tenant_admin", true);
  try {
    await page.click("Permissões extras");
    assert.ok(page.content().includes(label));
    assert.match(page.content(), /Sem concessão ativa/);
    await page.fill("text", "   ");
    await page.click("Conceder");
    assert.match(page.content(), /Informe o motivo/);
    assert.deepEqual(page.posts, []);

    await page.fill("text", "  Revisão do arremate  ");
    await page.click("Conceder");
    const expected = { permission, effect: "allow", reason: "Revisão do arremate", expiresAt: null };
    assert.deepEqual(page.posts, [expected]);
    assert.match(page.content(), /Informe a validade/);
    assert.doesNotMatch(page.content(), /Permissão concedida/);

    const date = "2099-08-15T14:30";
    await page.fill("datetime-local", date);
    await page.click("Conceder");
    const dated = { ...expected, expiresAt: new Date(date).toISOString() };
    assert.deepEqual(page.posts, [expected, dated]);
    assert.match(page.content(), /não confirmou/);
    assert.doesNotMatch(page.content(), /Permissão concedida/);
    await page.click("Conceder");
    assert.deepEqual(page.posts, [expected, dated, dated]);
    assert.equal(page.reads(), 3);
    assert.match(page.content(), /Permissão concedida/);
    assert.match(page.content(), /15\/08\/2099/);
  } finally {
    await page.unmount();
  }
});
