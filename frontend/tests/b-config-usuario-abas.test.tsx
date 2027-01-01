import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CONFIGURACOES-USUARIO — Segurança, Preferências de trabalho e Ajuda, com o servidor dublado.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
Object.assign(globalThis, {
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});

type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let preferences: Record<string, unknown> = {};
let factorActive = false;
let recoveryRemaining = 0;
let faq: { id: string; subject: string; answer: string }[] = [];
let failures: Record<string, { status: number; reason: string }> = {};
let menu: unknown = { data: [] };

const reply = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
const device = (id: string, label: string, current: boolean) => ({
  id,
  deviceLabel: label,
  current,
  signedInAt: "2026-12-20T10:00:00.000Z",
  lastActivityAt: "2026-12-21T10:00:00.000Z",
});

globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const path = String(input).replace(/^.*\/api\/v1/, "");
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  calls.push({ method, path, body });
  const failure = failures[path];
  if (failure) return reply(failure.status, { error: { code: "X", reason: failure.reason, message: "mensagem crua do servidor" } });
  if (path === "/me/account") {
    return reply(200, {
      data: { name: "Marina Exemplo", email: "marina@exemplo.invalid", nickname: null, roles: [], access: { organizationWide: true, yards: [] }, hasPhoto: false },
    });
  }
  if (path === "/me/preferences") {
    if (method === "PATCH") {
      for (const [key, value] of Object.entries(body ?? {})) {
        if (value === null) delete preferences[key];
        else preferences[key] = value;
      }
    }
    return reply(200, { data: { ...preferences } });
  }
  if (path === "/me/security") return reply(200, { data: { secondFactorActive: factorActive, secondFactorRequired: true, recoveryCodesRemaining: recoveryRemaining } });
  if (path === "/me/sessions") {
    return reply(200, {
      data: {
        devices: [device("s-atual", "Chrome no Windows", true), device("s-outro", "Edge no Windows", false)],
        recentAccesses: [{ deviceLabel: "Chrome no Windows", signedInAt: "2026-12-20T10:00:00.000Z", current: true }],
      },
    });
  }
  if (path === "/auth/mfa/enroll") return reply(201, { data: { secret: "ABCDEFGHIJKLMNOP", otpauth_uri: "otpauth://totp/x" } });
  if (path === "/auth/mfa/confirm") {
    factorActive = true;
    return reply(200, { data: { enabled: true, recovery_codes: [] } });
  }
  if (path === "/auth/mfa/recovery-codes") {
    recoveryRemaining = 10;
    return reply(200, { data: { recovery_codes: Array.from({ length: 10 }, (_, i) => `AAAA-111${i}`) } });
  }
  if (path === "/navigation/menu") return reply(200, menu);
  if (path.startsWith("/faq")) return reply(200, { items: faq, pagination: { limit: 100, offset: 0, total: faq.length } });
  return reply(200, { data: [] });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { AccountSettingsPage } = await import("../src/modules/account/pages/AccountSettingsPage");
const { NotificationsPage } = await import("../src/modules/notifications/pages/NotificationsPage");
const { ChangePasswordPage } = await import("../src/pages/ChangePasswordPage");
const { resolveStartRoute, startPageGroups } = await import("../src/modules/account/start-page");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 40)));
let route = "";
let routeState: unknown = null;

function RouteProbe() {
  const location = useLocation();
  route = location.pathname;
  routeState = location.state;
  return null;
}

function seed(permissions: string[] = ["dashboard:read", "work_orders:read", "faq:read"]) {
  dom.storage.clear();
  calls = [];
  preferences = {};
  factorActive = false;
  recoveryRemaining = 0;
  faq = [];
  failures = {};
  menu = { data: [], metadata: { effectivePermissions: permissions, allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")) } };
  window.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização Exemplo", role: "manager", permissions }),
  );
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "pessoa-1", name: "Marina Exemplo", permissions } as typeof mockSession.user });
}

async function mount(element: unknown, path = "/minhas-configuracoes", state?: unknown) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const tree = h(
    MemoryRouter,
    { initialEntries: [{ pathname: path, state }] },
    h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(RouteProbe), h(Routes, null, h(Route, { path, element: element as never }), h(Route, { path: "*", element: null })),
    ))),
  );
  await act(async () => root.render(tree as never));
  await settle();
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const openSection = async (label: string) => {
  const view = await mount(h(AccountSettingsPage, {}));
  await click(button(view.container, label));
  return view;
};
const buttons = (root: MiniDomElement, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label);
const button = (root: MiniDomElement, label: string) => buttons(root, label)[0];
const dialog = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const click = async (el: MiniDomElement) => {
  assert.ok(el, "o botão precisa existir");
  await act(async () => void (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const type = async (el: MiniDomElement, value: string) => {
  await act(async () => void (propsOf(el).onChange as (event: unknown) => void)({ target: { value, checked: true } }));
};
const submit = async (root: MiniDomElement) => {
  const form = elements(root, (el) => el.localName === "form")[0];
  await act(async () => void (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const inputs = (root: MiniDomElement) => elements(root, (el) => el.localName === "input" && el.getAttribute("type") !== "email");
const called = (path: string) => calls.filter((call) => call.path === path);
const stored = () => [...(dom.storage as unknown as Map<string, string>).values()].join(" ");

test("Segurança: desconectar aparelhos só depois de confirmar, e a recusa aparece", async () => {
  seed();
  const view = await openSection("Segurança");
  try {
    const row = elements(view.container, (el) => el.localName === "button" && text(el).startsWith("Edge no Windows"))[0];
    await click(row);
    await click(button(view.container, "Sair deste aparelho"));
    assert.equal(called("/me/sessions/s-outro/revoke").length, 0, "só confirma depois");
    await click(buttons(dialog(view.container), "Sair deste aparelho")[0]);
    assert.equal(called("/me/sessions/s-outro/revoke")[0].method, "POST");
    assert.match(text(view.container), /Aparelho desconectado/);

    failures = { "/me/sessions/revoke-others": { status: 409, reason: "current_session_unknown" } };
    await click(button(view.container, "Sair dos outros"));
    assert.match(text(dialog(view.container)), /todos os pátios desta organização/);
    assert.match(text(dialog(view.container)), /Este aparelho continua conectado/);
    assert.equal(called("/me/sessions/revoke-others").length, 0);
    await click(buttons(dialog(view.container), "Sair dos outros")[0]);
    assert.match(text(dialog(view.container)), /entre de novo/);
    assert.doesNotMatch(text(view.container), /mensagem crua/);
  } finally {
    await view.unmount();
  }
});

test("Segurança: senha errada não repete o pedido; chave e códigos ficam só na memória", async () => {
  seed();
  const view = await openSection("Segurança");
  try {
    await click(button(view.container, "Ativar"));
    failures = { "/auth/mfa/enroll": { status: 401, reason: "invalid_credentials" } };
    await type(inputs(dialog(view.container))[0], "errada");
    await submit(view.container);
    assert.match(text(dialog(view.container)), /A senha atual não confere/);
    assert.equal(called("/auth/mfa/enroll").length, 1, "uma tentativa, um pedido (conta para o bloqueio)");
    assert.equal(called("/auth/refresh").length, 0);

    failures = {};
    await type(inputs(dialog(view.container))[0], "certa");
    await submit(view.container);
    assert.deepEqual(called("/auth/mfa/enroll")[1].body, { currentPassword: "certa" });
    assert.match(text(dialog(view.container)), /ABCD EFGH IJKL MNOP/);
    assert.equal(elements(dialog(view.container), (el) => el.localName === "svg" && el.getAttribute("aria-label") === "QR code para cadastrar esta conta no aplicativo de códigos").length, 1);

    await type(inputs(dialog(view.container))[0], "123456");
    await submit(view.container);
    assert.deepEqual(called("/auth/mfa/confirm")[0].body, { code: "123456" });
    assert.equal(dialog(view.container), undefined);
    assert.match(text(view.container), /Segundo fator ativado/);
    assert.match(text(view.container), /Nenhum código de reserva/);
    assert.ok(button(view.container, "Criar códigos de reserva"));
    assert.doesNotMatch(stored(), /ABCDEFGH|AAAA-1111/);
  } finally {
    await view.unmount();
  }
});

test("D01-T4 códigos de reserva só aparecem quando pedidos com senha e TOTP", async () => {
  seed();
  factorActive = true;
  const view = await openSection("Segurança");
  try {
    assert.match(text(view.container), /Nenhum código de reserva/);
    await click(button(view.container, "Criar códigos de reserva"));
    assert.equal(called("/auth/mfa/recovery-codes").length, 0);
    const open = dialog(view.container);
    assert.equal(inputs(open).length, 2);
    await type(inputs(open)[0], "certa");
    await type(inputs(open)[1], "123456");
    failures = { "/auth/mfa/recovery-codes": { status: 401, reason: "invalid_mfa_code" } };
    await submit(view.container);
    assert.equal(called("/auth/mfa/recovery-codes").length, 1);
    assert.equal(called("/auth/refresh").length, 0, "não repete tentativa sensível");
    assert.match(text(dialog(view.container)), /código não confere/i);
    failures = {};
    await submit(view.container);
    assert.deepEqual(called("/auth/mfa/recovery-codes")[1].body, { currentPassword: "certa", code: "123456" });
    assert.match(text(dialog(view.container)), /AAAA-1111/);
    assert.equal(propsOf(button(dialog(view.container), "Concluir")).disabled, true);
    assert.doesNotMatch(stored(), /AAAA-1111|certa|123456/);
    await type(inputs(dialog(view.container))[0], "on");
    await click(button(dialog(view.container), "Concluir"));
    assert.equal(dialog(view.container), undefined);
    assert.match(text(view.container), /10 códigos de reserva/);
    await click(button(view.container, "Criar novos códigos de reserva"));
    assert.doesNotMatch(text(dialog(view.container)), /AAAA-1111/);
    await click(button(dialog(view.container), "Cancelar"));
    assert.equal(dialog(view.container), undefined);
  } finally {
    await view.unmount();
  }
});

test("Segurança: sem permissão no bloco, a tela diz e não mostra dado", async () => {
  seed();
  failures = { "/me/sessions": { status: 403, reason: "forbidden" } };
  const view = await openSection("Segurança");
  try {
    assert.match(text(view.container), /Acesso não permitido/);
    assert.equal(button(view.container, "Sair dos outros"), undefined);
  } finally {
    await view.unmount();
  }
});

test("Trocar senha: confirma, vai para a mesma tela e a sessão inteira não é mandada embora", async () => {
  seed();
  const view = await openSection("Segurança");
  await click(button(view.container, "Trocar senha"));
  assert.equal(route, "/minhas-configuracoes", "só depois de confirmar");
  assert.match(text(dialog(view.container)), /Você vai sair dos aparelhos, inclusive deste, nas organizações em que a nova senha passar a valer\. Onde você usa outra senha, nada muda\./);
  await click(button(dialog(view.container), "Continuar"));
  assert.equal(route, "/change-password");
  assert.deepEqual(routeState, { voltarPara: "/minhas-configuracoes" });
  await view.unmount();

  const page = await mount(h(ChangePasswordPage), "/change-password", { voltarPara: "/minhas-configuracoes" });
  try {
    assert.equal(route, "/change-password");
    assert.match(text(page.container), /Senha atual/);
    assert.doesNotMatch(text(page.container), /provisória/);
    failures = { "/auth/password": { status: 401, reason: "invalid_credentials" } };
    const fields = ["wa-current", "wa-next", "wa-confirm"].map((id) => elements(page.container, (el) => el.getAttribute("id") === id)[0]);
    await type(fields[0], "senha-antiga-x");
    await type(fields[1], "senha-nova-123");
    await type(fields[2], "senha-nova-123");
    await submit(page.container);
    assert.match(text(page.container), /A senha atual não confere/);
    assert.equal(called("/auth/password").length, 1);
    await click(button(page.container, "Voltar"));
    assert.equal(route, "/minhas-configuracoes");
    assert.deepEqual(routeState, { secao: "seguranca" });
  } finally {
    await page.unmount();
  }
});

test("Troca de senha: sessão inteira sem o pedido continua indo para o início", async () => {
  seed();
  const page = await mount(h(ChangePasswordPage), "/change-password");
  assert.equal(route, "/select-context");
  await page.unmount();
});

test("Preferências: grava só o que mudou, e a tela inicial vale só para tela que a pessoa acessa", async () => {
  seed();
  const session = getStoredAuthSession();
  assert.ok(session);
  setStoredAuthSession({ ...session, tenant: { id: "org-1", name: "Organização Exemplo" } });
  menu = {
    data: [{ id: "operations.workOrders", path: "/work-orders", label: "Ordens de Serviço", status: "implemented" }],
    metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: [] },
  };
  const view = await openSection("Preferências de trabalho");
  try {
    const select = elements(view.container, (el) => el.localName === "select")[0];
    assert.ok(elements(select, (el) => el.localName === "option" && propsOf(el).value === "/work-orders").length);
    await type(select, "/work-orders");
    await click(button(view.container, "Salvar"));
    assert.deepEqual(called("/me/preferences").filter((call) => call.method === "PATCH").at(-1)?.body, { startPage: "/work-orders" });
    const fifty = inputs(view.container).find((el) => propsOf(el).value === 50)!;
    await type(fifty, "50");
    await click(button(view.container, "Salvar"));
    assert.deepEqual(called("/me/preferences").filter((call) => call.method === "PATCH").at(-1)?.body, { pageSize: 50 });
  } finally {
    await view.unmount();
  }
  const user = { roles: ["Gestor Operacional"], permissions: ["dashboard:read", "work_orders:read"] };
  assert.ok(startPageGroups(user).every((group) => group.items.every((item) => !item.path.includes("?"))));
  preferences = { startPage: "/work-orders" };
  assert.equal(await resolveStartRoute({ tenantId: "org-1" }, user, "/dashboard"), "/work-orders");
  preferences = { startPage: "/tela-que-nao-existe" };
  assert.equal(await resolveStartRoute({ tenantId: "org-1" }, user, "/dashboard"), "/dashboard");
});

test("P-CONTA-TELA-INICIAL: a tela que o menu do servidor não dá à pessoa cai na tela do perfil", async () => {
  seed();
  const user = { roles: ["Gestor Operacional"], permissions: ["dashboard:read", "work_orders:read"] };
  const context = { token: "sessao-nova", tenantId: "org-1" };
  const entry = (path: string) => ({ id: path, label: path, path, status: "available" });
  preferences = { startPage: "/work-orders" };
  try {
    menu = { data: [entry("/dashboard"), entry("/work-orders")], metadata: { governedPaths: ["/dashboard", "/work-orders"] } };
    assert.equal(await resolveStartRoute(context, user, "/dashboard"), "/work-orders", "no menu: abre a escolhida");
    menu = { data: [entry("/dashboard")], metadata: { governedPaths: ["/dashboard", "/work-orders"] } };
    assert.equal(await resolveStartRoute(context, user, "/dashboard"), "/dashboard", "fora do menu: a do perfil");
    failures = { "/navigation/menu": { status: 503, reason: "unavailable" } };
    assert.equal(await resolveStartRoute(context, user, "/dashboard"), "/dashboard", "sem resposta do menu: a do perfil");
  } finally {
    menu = { data: [] };
    failures = {};
  }
});

test("T-AC-TELA-INICIAL · a preferência segue os metadados efetivos do menu", async () => {
  seed();
  const user = { roles: ["Gestor Operacional"], permissions: ["dashboard:read", "work_orders:read"] };
  const context = { token: "sessao-nova", tenantId: "org-1" };
  const data = [{ id: "operations.workOrders", label: "Ordens de Serviço", path: "/work-orders", status: "implemented" }];
  preferences = { startPage: "/work-orders" };
  try {
    menu = { data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: [] } };
    assert.equal(await resolveStartRoute(context, user, "/dashboard"), "/work-orders");
    menu = { data, metadata: {} };
    assert.equal(await resolveStartRoute(context, user, "/dashboard"), "/dashboard");
  } finally {
    menu = { data: [] };
  }
});

test("Ajuda: perguntas só para quem pode ler, e o bloco some sem pergunta", async () => {
  seed();
  faq = [{ id: "f1", subject: "Como peço acesso a outro pátio?", answer: "Fale com quem administra os usuários." }];
  let view = await openSection("Ajuda");
  await click(elements(view.container, (el) => el.localName === "button" && text(el).startsWith("Como peço"))[0]);
  assert.match(text(view.container), /Fale com quem administra os usuários\./);
  await view.unmount();

  seed();
  view = await openSection("Ajuda");
  assert.doesNotMatch(text(view.container), /Perguntas frequentes/);
  assert.match(text(view.container), /Atalhos de teclado/);
  await view.unmount();

  seed(["dashboard:read"]);
  view = await openSection("Ajuda");
  assert.equal(calls.filter((call) => call.path.startsWith("/faq")).length, 0);
  await view.unmount();
});

test("T-F6-AVISOS: a central inclui todas e oferece filtro para as silenciadas", async () => {
  seed(["notifications:read"]);
  const view = await mount(h(NotificationsPage), "/notifications");
  const listing = () => calls.filter(({ path }) => path.startsWith("/notifications?")).at(-1)?.path ?? "";
  try {
    assert.match(listing(), /[?&]muted=include(?:&|$)/);
    const select = elements(view.container, (el) => el.localName === "select" && el.getAttribute("id") === "inbox-muted")[0];
    assert.ok(select, "o filtro de silenciadas precisa estar disponível na central");
    await type(select, "only");
    await settle();
    assert.match(listing(), /[?&]muted=only(?:&|$)/);
    await type(select, "all");
    await settle();
    assert.match(listing(), /[?&]muted=include(?:&|$)/);
  } finally {
    await view.unmount();
  }
});
