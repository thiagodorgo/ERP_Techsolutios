import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-02 (02b) · T-02B-04: Usuários REAL montada em DOM na aparência A, editando escopo de acesso via
// UserFormModal -> PUT /users/:id/access-scope, preservando campos em recusa e ocultando ação fora de alcance.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { appearanceStorageKey } = await import("../src/modules/appearance/appearance.storage");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

const TENANT = "ten-02b-users";
const ALICE_ID = "11111111-1111-4111-8111-111111111101";
const BETO_ID = "11111111-1111-4111-8111-111111111102";
const YARD_1 = "yard-02b-1";
const YARD_2 = "yard-02b-2";
const BRANCH_1 = "branch-02b-1";
const AUTH_1 = "prof-02b-1";
const TEAM_1 = "team-02b-1";
const PERMS = ["users.read", "users.manage", "audit.read", "sessions:read", "roles.manage", "yard:read", "branches:read", "teams:read", "jurisdiction:read"];

type ScopePayload = { readonly scope_type: string; readonly resource_id: string | null };
type PutBehavior = "ok" | "fail422";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function mountUsers(appearance: "A" | "B" | "C", putBehavior: PutBehavior = "ok") {
  const puts: Array<{ url: string; scopes: ScopePayload[] }> = [];
  const patches: Array<{ url: string; body: unknown }> = [];
  const expected: unknown[] = [];
  let aliceScopes = [{ scopeType: "YARD", resourceId: YARD_1 }];

  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: PERMS, backendRoles: ["tenant_admin"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: TENANT, tenantName: "Pátio Teste 02b", tenantStatus: "active",
    branchId: BRANCH_1, branchName: "Filial 1", role: "Administrador", permissions: PERMS, enabledModules: ["users", "patios"], scope: "tenant",
  }));
  const appKey = appearanceStorageKey(TENANT, mockSession.user.id)!;
  dom.storage.set(appKey, JSON.stringify({ usuarios: appearance }));

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const method = init?.method ?? "GET";

    if (method === "GET" && /^\/users(\?|$)/.test(url)) {
      return json(200, {
        data: {
          items: [
            { id: ALICE_ID, name: "Alice Alcance", email: "alice@exemplo.invalid", roles: ["field_technician"], branchIds: [], status: "active", manageable: true, canAdjustScope: true, createdAt: "2026-12-01T10:00:00.000Z" },
            { id: BETO_ID, name: "Beto Restrito", email: "beto@exemplo.invalid", roles: ["manager"], branchIds: [], status: "active", manageable: false, createdAt: "2026-12-01T10:00:00.000Z" },
          ],
          pagination: { limit: 20, offset: 0, total: 2 },
          viewer: { wholeCompany: true, assignableRoles: ["field_technician", "manager", "operator"] },
        },
      });
    }
    if (method === "GET" && url === `/users/${ALICE_ID}/access-scope`) {
      return json(200, { data: { scopes: aliceScopes } });
    }
    if (method === "PATCH" && url === `/users/${ALICE_ID}`) {
      patches.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return json(200, { data: { id: ALICE_ID, name: "Alice Alcance", email: "alice@exemplo.invalid", roles: ["field_technician"], branchIds: [], status: "active", manageable: true, createdAt: "2026-12-01T10:00:00.000Z" } });
    }
    if (method === "PUT" && url === `/users/${ALICE_ID}/access-scope`) {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { scopes: ScopePayload[]; expected_scopes?: unknown };
      puts.push({ url, scopes: parsed.scopes });
      expected.push(parsed.expected_scopes);
      if (putBehavior === "fail422") {
        return json(422, { error: { code: "VALIDATION_ERROR", reason: "invalid_access_scope", message: "Escopo inválido" } });
      }
      aliceScopes = parsed.scopes.map((s) => ({ scopeType: s.scope_type, resourceId: s.resource_id }));
      return json(200, { data: { scopes: aliceScopes } });
    }
    if (url.startsWith("/yards")) return json(200, { data: { items: [{ id: YARD_1, name: "Pátio Alpha" }, { id: YARD_2, name: "Pátio Beta" }], pagination: { limit: 20, offset: 0, total: 2 } } });
    if (url.startsWith("/branches")) return json(200, { data: { items: [{ id: BRANCH_1, name: "Filial Centro" }], pagination: { limit: 20, offset: 0, total: 1 } } });
    if (url.startsWith("/teams")) return json(200, { data: { items: [{ id: TEAM_1, name: "UOP Norte", type: "operational" }], pagination: { limit: 20, offset: 0, total: 1 } } });
    if (url.startsWith("/jurisdiction-profiles")) return json(200, { items: [{ id: AUTH_1, name: "Delegacia Modelo" }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (url.startsWith("/sessions/access-history")) return json(200, { data: { accesses: [] } });
    if (url.startsWith("/sessions")) return json(200, { data: { sessions: [] } });
    if (url.startsWith("/roles")) return json(200, { data: [] });
    if (url === "/me") return json(200, { data: { accessScope: { organizationWide: true } } });
    if (url === "/navigation/menu") return json(200, { data: [] });
    return json(200, { data: [] });
  }) as typeof fetch;

  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/users"] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))),
    );
  });
  await settle();

  const fire = async (el: MiniDomNode | undefined, handler: string, ev: Record<string, unknown> = {}) => {
    assert.ok(el, `elemento ausente para ${handler}`);
    const fn = propsOf(el as MiniDomElement)[handler] as ((e: unknown) => Promise<void> | void) | undefined;
    assert.equal(typeof fn, "function", `${handler} ausente`);
    await act(async () => fn!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...ev }));
    await settle();
  };

  return {
    container,
    puts,
    patches,
    expected,
    content: () => text(container),
    openRow: (name: string) => fire(elements(container, (el) => el.localName === "tr" && el.hasAttribute("aria-expanded") && text(el).includes(name))[0], "onClick"),
    button: (label: RegExp) => elements(container, (el) => el.localName === "button" && (label.test(text(el).trim()) || label.test(el.getAttribute("aria-label") ?? "")))[0],
    click: (el: MiniDomNode | undefined) => fire(el, "onClick"),
    byId: (id: string) => elements(container, (el) => el.getAttribute("id") === id)[0],
    toggleCheckbox: (id: string) => {
      const el = elements(container, (node) => node.getAttribute("id") === id)[0];
      assert.ok(el, `checkbox ${id} ausente`);
      return fire(el, "onChange", { target: { checked: !propsOf(el).checked } });
    },
    select: (id: string, value: string) => fire(elements(container, (node) => node.getAttribute("id") === id)[0], "onChange", { target: { value } }),
    submitModal: () => fire(elements(container, (el) => el.localName === "form")[0], "onSubmit"),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

test("T-02B-04 / aparência única: UsersPage carrega e salva escopo via PUT /access-scope e oculta edição fora de alcance", async () => {
  const app = "B";
  const view = await mountUsers(app, "ok");
  try {
    const rootEl = elements(view.container, (el) => el.getAttribute("data-aparencia") === app)[0];
    assert.ok(rootEl, `data-aparencia=${app} ausente`);
    assert.match(view.content(), /Usuários da organização/, `cabeçalho da aparência ${app}`);

    // Usuário fora do alcance (manageable=false): Editar usuário não aparece.
    await view.openRow("Beto Restrito");
    assert.equal(view.button(/^Editar usuário$/), undefined, `${app}: ator fora do alcance não vê Editar usuário`);
    assert.equal(view.button(/^Onde a pessoa trabalha$/), undefined, `${app}: nem o alcance da pessoa`);

    // Usuário no alcance: Onde a pessoa trabalha -> marca pátio + Mais opções -> grava via PUT.
    await view.openRow("Alice Alcance");
    assert.ok(view.button(/^Editar usuário$/), `${app}: botão Editar usuário visível`);
    const adjustBtn = view.button(/^Onde a pessoa trabalha$/);
    assert.ok(adjustBtn, `${app}: botão Onde a pessoa trabalha visível`);
    await view.click(adjustBtn);

    const scopeField = view.byId("user-field-scope");
    assert.equal(scopeField?.getAttribute("data-state"), "loaded", `${app}: escopo carregado via GET`);
    assert.equal(propsOf(view.byId(`user-field-scope-yard-${YARD_1}`) as MiniDomElement).checked, true, `${app}: Pátio Alpha pré-marcado`);
    assert.equal(propsOf(view.byId(`user-field-scope-yard-${YARD_2}`) as MiniDomElement).checked, false, `${app}: Pátio Beta desmarcado`);

    await view.toggleCheckbox(`user-field-scope-yard-${YARD_2}`);
    const moreBtn = view.button(/Mais opções/);
    assert.ok(moreBtn, `${app}: Mais opções disponível`);
    await view.click(moreBtn);
    await view.toggleCheckbox(`user-field-scope-branch-${BRANCH_1}`);
    await view.toggleCheckbox(`user-field-scope-authority-${AUTH_1}`);
    await view.toggleCheckbox(`user-field-scope-team-${TEAM_1}`);
    await view.toggleCheckbox(`user-field-scope-team-${TEAM_1}`);
    assert.equal(propsOf(view.byId(`user-field-scope-yard-${YARD_1}`) as MiniDomElement).checked, true);
    assert.equal(propsOf(view.byId(`user-field-scope-yard-${YARD_2}`) as MiniDomElement).checked, true);
    await view.toggleCheckbox(`user-field-scope-team-${TEAM_1}`);

    await view.submitModal();

    assert.equal(view.patches.length, 0, `${app}: o cadastro não mudou, então não há PATCH /users`);
    assert.equal(view.puts.length, 1, `${app}: PUT /access-scope executado`);
    assert.deepEqual(view.expected, [[{ scopeType: "YARD", resourceId: YARD_1 }]], `${app}: a gravação leva o alcance lido`);
    const sent = view.puts[0]!.scopes;
    assert.equal(sent.length, 5);
    assert.ok(sent.some((s) => s.scope_type === "YARD" && s.resource_id === YARD_1));
    assert.ok(sent.some((s) => s.scope_type === "YARD" && s.resource_id === YARD_2));
    assert.ok(sent.some((s) => s.scope_type === "BRANCH" && s.resource_id === BRANCH_1));
    assert.ok(sent.some((s) => s.scope_type === "AUTHORITY" && s.resource_id === AUTH_1));
    assert.ok(sent.some((s) => s.scope_type === "TEAM" && s.resource_id === TEAM_1));
    assert.equal(elements(view.container, (el) => el.localName === "form").length, 0, `${app}: modal fecha ao salvar com sucesso`);
  } finally {
    await view.unmount();
  }
});

test("T-02B-04 / M-02B-04: falha no PUT /access-scope mantém o modal aberto, ancora erro e preserva escolhas", async () => {
  const view = await mountUsers("B", "fail422");
  try {
    await view.openRow("Alice Alcance");
    await view.click(view.button(/^Onde a pessoa trabalha$/));
    await view.toggleCheckbox(`user-field-scope-yard-${YARD_2}`);
    await view.submitModal();

    assert.equal(view.puts.length, 1);
    assert.equal(elements(view.container, (el) => el.localName === "form").length, 1, "recusa mantém o modal aberto");
    const form = elements(view.container, (el) => el.localName === "form")[0]!;
    assert.match(text(form), /Alcance do usuário.*Escopo de acesso inválido\./s, "a recusa aparece na própria janela");
    assert.equal(propsOf(view.byId(`user-field-scope-yard-${YARD_2}`) as MiniDomElement).checked, true, "escolha marcada permanece preservada");
  } finally {
    await view.unmount();
  }
});
