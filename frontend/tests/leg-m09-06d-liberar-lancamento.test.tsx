import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M09-06d — "Liberar lançamento" na linha aberta do usuário (POST /impound-late-entry-grants). `UsersPage` real,
// com os provedores e hooks reais no DOM mínimo; a rede é o único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const session = mockSessionForEmail("gestor.web@techsolutions.example");

const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const ORG = "org-liberar-lancamento";
const PERSON = { roles: ["operator"], status: "active", createdAt: "2026-01-10T13:00:00.000Z" };
const USERS = [
  { ...PERSON, id: "u-ana", name: "Ana Ativa", email: "ana@exemplo.invalid" },
  { ...PERSON, id: "u-fora", name: "Fábio Fora", email: "fabio@exemplo.invalid", manageable: false },
  // A própria pessoa que está usando a tela (o servidor compara sem diferenciar maiúsculas).
  { ...PERSON, id: session.user.id.toUpperCase(), name: "Eu Mesma", email: "eu@exemplo.invalid" },
];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ACTION = "Liberar lançamento";
const CONFIRM = "Liberar por hoje";

type Scenario = { permissions?: string[]; refuse?: { status: number; reason: string }; hold?: Promise<void>; modules?: string[] | "falha" };

async function mount(scenario: Scenario = {}) {
  const permissions = scenario.permissions ?? ["users.read", "late_entry:grant"];
  const posts: unknown[] = [];
  dom.storage.clear();
  setStoredAuthSession({ ...session, tenant: { id: ORG, name: "Organização de Teste" }, user: { ...session.user, permissions, backendRoles: ["manager"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: ORG, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["users"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (url === "/impound-late-entry-grants" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      await scenario.hold;
      const refuse = scenario.refuse;
      if (refuse) return json(refuse.status, { error: { code: "X", reason: refuse.reason, message: "recusa do servidor" } });
      return json(201, { data: { id: "g-1" } });
    }
    if (url === "/navigation/menu") {
      const enabledModules = scenario.modules ?? ["patios"];
      if (enabledModules === "falha") return json(503, {});
      const users = { id: "users", path: "/users", label: "Usuários", group: "tenant", status: "implemented" };
      return json(200, { data: [users], metadata: { enabledModules } });
    }
    if (/^\/users(\?|$)/.test(url)) return json(200, { items: USERS, pagination: { limit: 100, offset: 0, total: USERS.length } });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/users"] },
      h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
  });
  await settle();

  const all = (name: string) => elements(container, (el) => el.localName === name);
  const button = (label: string) => all("button").find((el) => text(el).trim() === label);
  const fire = async (el: MiniDomNode | undefined, handler: string, event: Record<string, unknown> = {}) => {
    assert.ok(el, `elemento de ${handler} não encontrado`);
    const fn = propsOf(el as MiniDomElement)[handler] as ((ev: unknown) => void) | undefined;
    assert.equal(typeof fn, "function", `${handler} ausente`);
    await act(async () => { fn!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...event }); });
    await settle();
  };
  const openRow = (name: string) => fire(all("tr").find((el) => el.hasAttribute("aria-expanded") && text(el).includes(name)), "onClick");
  const field = (id: string) => elements(container, (el) => el.getAttribute("id") === id)[0];
  const dialog = () => elements(container, (el) => el.getAttribute("role") === "dialog")[0];
  const reason = () => field("late-entry-reason");
  return {
    posts, button, fire, openRow, dialog, reason,
    type: (value: string) => fire(reason(), "onChange", { target: { value } }),
    submit: () => fire(all("form")[0], "onSubmit"),
    content: () => text(container),
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("a ação aparece na linha aberta de outra pessoa para quem pode liberar", async () => {
  const page = await mount();
  try {
    await page.openRow("Ana Ativa");
    assert.ok(page.button(ACTION));
    assert.doesNotMatch(page.content(), /Seu perfil só consulta os usuários/);
  } finally { await page.unmount(); }
});

test("sem a permissão de liberar, a ação não aparece", async () => {
  const page = await mount({ permissions: ["users.read", "users.manage"] });
  try {
    await page.openRow("Ana Ativa");
    assert.equal(page.button(ACTION), undefined);
  } finally { await page.unmount(); }
});

test("com o módulo Pátios desligado, ou sem a lista de módulos, a ação não aparece", async () => {
  for (const modules of [["users"], "falha"] as const) {
    const page = await mount({ modules: modules === "falha" ? modules : [...modules] });
    try {
      await page.openRow("Ana Ativa");
      assert.equal(page.button(ACTION), undefined, String(modules));
      assert.match(page.content(), /Seu perfil só consulta os usuários/);
    } finally { await page.unmount(); }
  }
});

test("não aparece na própria pessoa nem em quem está fora do alcance", async () => {
  for (const name of ["Eu Mesma", "Fábio Fora"]) {
    const page = await mount();
    try {
      await page.openRow(name);
      assert.equal(page.button(ACTION), undefined, name);
    } finally { await page.unmount(); }
  }
});

test("a janela exige o motivo e envia só a pessoa e o motivo", async () => {
  const page = await mount();
  try {
    await page.openRow("Ana Ativa");
    const trigger = page.button(ACTION)!;
    trigger.focus();
    await page.fire(trigger, "onClick");
    assert.ok(page.dialog(), "a janela abre");
    assert.match(text(page.dialog()!), /Ana Ativa/);
    assert.match(text(page.dialog()!), /Vale somente hoje/);
    assert.equal(dom.doc.activeElement.getAttribute("id"), "late-entry-reason", "foco entra no motivo");
    assert.equal(propsOf(page.reason()!).maxLength, 500);

    await page.type("   ");
    await page.submit();
    assert.match(page.content(), /Informe o motivo/);
    assert.equal(page.posts.length, 0);

    await page.type("  Chegada fora do expediente  ");
    await page.submit();
    assert.deepEqual(page.posts, [{ requesterUserId: "u-ana", reason: "Chegada fora do expediente" }]);
    assert.equal(page.dialog(), undefined, "a janela fecha");
    assert.match(page.content(), /Lançamento liberado para Ana Ativa\. Vale somente hoje\./);
    assert.equal(dom.doc.activeElement, trigger, "o foco volta para a ação");
    const avisos = () => page.content().split("Lançamento liberado para Ana Ativa. Vale somente hoje.").length - 1;
    assert.equal(avisos(), 2, "no topo e na linha aberta da pessoa");
    await page.openRow("Fábio Fora");
    assert.equal(avisos(), 1, "a linha de outra pessoa não repete o aviso");
  } finally { await page.unmount(); }
});

test("fechar a janela devolve o foco à ação sem enviar nada", async () => {
  const page = await mount();
  try {
    await page.openRow("Ana Ativa");
    const trigger = page.button(ACTION)!;
    trigger.focus();
    await page.fire(trigger, "onClick");
    await page.fire(page.button("Cancelar"), "onClick");
    assert.equal(page.dialog(), undefined);
    assert.equal(page.posts.length, 0);
    assert.equal(dom.doc.activeElement, trigger);
  } finally { await page.unmount(); }
});

test("enquanto grava, um segundo envio não repete o pedido", async () => {
  let release!: () => void;
  const page = await mount({ hold: new Promise<void>((resolve) => { release = resolve; }) });
  try {
    await page.openRow("Ana Ativa");
    await page.fire(page.button(ACTION), "onClick");
    await page.type("Motivo");
    await page.submit();
    assert.equal(propsOf(page.button("Liberando…")!).disabled, true);
    await page.submit();
    assert.equal(page.posts.length, 1);
  } finally {
    release();
    await settle();
    await page.unmount();
  }
});

for (const [status, reason, expected] of [
  [403, "target_not_manageable", /Esta pessoa está fora do seu alcance/],
  [404, "user_not_found", /Este usuário não foi encontrado nesta organização/],
  [403, "late_entry_grant_forbidden", /O seu acesso não permite liberar lançamento/],
  [500, "internal", /Não foi possível liberar o lançamento/],
] as const) {
  test(`recusa ${reason}: mensagem própria e a janela continua aberta`, async () => {
    const page = await mount({ refuse: { status, reason } });
    try {
      await page.openRow("Ana Ativa");
      await page.fire(page.button(ACTION), "onClick");
      await page.type("Motivo");
      dom.doc.activeElement = dom.doc.body; // o botão desabilitado durante o envio larga o foco no navegador
      await page.submit();
      assert.ok(page.dialog());
      assert.equal(dom.doc.activeElement.getAttribute("id"), "late-entry-reason", "o foco volta ao motivo");
      assert.match(text(page.dialog()!), expected);
      assert.doesNotMatch(page.content(), /Lançamento liberado para/);
      assert.equal(propsOf(page.button(CONFIRM)!).disabled, false);
    } finally { await page.unmount(); }
  });
}
