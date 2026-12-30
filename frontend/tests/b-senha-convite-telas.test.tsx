import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-SENHA-CONVITE (F4) — o que a tela conta sobre o convite por e-mail (CA-14 a CA-17): o resultado depois de criar o
// usuário, o reenvio pelo "Editar usuário", o aviso do console da plataforma e o aviso do login depois do link.
// Telas e provedores reais no mini-DOM do repositório; o `fetch` é o único dublê.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const historyStub = { replaceState: () => undefined, pushState: () => undefined };
Object.assign(dom.win, { history: historyStub });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { UserFormModal } = await import("../src/modules/users/components/UserFormModal");
const { OrganizationAdminDialog } = await import("../src/modules/platform/components/OrganizationAdminDialog");
const { NewOrganizationResultView } = await import("../src/modules/platform/components/NewOrganizationDialog");
const { AccountLinkPage } = await import("../src/pages/AccountLinkPage");
const { LoginPage } = await import("../src/pages/LoginPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { PASSWORD_CHANGED_NOTICE, PASSWORD_CREATED_NOTICE } = await import("../src/modules/auth/auth.adapter");

type User = import("../src/modules/users/users.types").User;
const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ---- o servidor de mentira -------------------------------------------------------------------------------------------
type Reply = { readonly status?: number; readonly body?: unknown; readonly reason?: string; readonly network?: boolean };
type Call = { readonly key: string; readonly body: string | undefined };
const SERVER_LEAK = "Patio Norte (tenant 7f3a)";
let calls: Call[] = [];
function serve(routes: Record<string, () => Reply>) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push({ key, body: init?.body === undefined ? undefined : String(init.body) });
    const reply = routes[key]?.() ?? (init?.method && init.method !== "GET" ? { status: 599, reason: "sem_rota" } : { body: { data: [] } });
    if (reply.network) throw new TypeError("fetch failed");
    const status = reply.status ?? 200;
    const body = status >= 400 ? { error: { code: "ERRO", reason: reply.reason ?? "erro", message: SERVER_LEAK } } : reply.body;
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const posts = () => calls.filter((call) => call.key.startsWith("POST "));

// ---- montagem e ações ------------------------------------------------------------------------------------------------
async function mount(element: unknown) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element as Parameters<typeof root.render>[0]));
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const buttons = (root: MiniDomElement, label: string) =>
  elements(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label));
const dialogs = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog");
const dialog = (root: MiniDomElement) => {
  const open = dialogs(root);
  assert.equal(open.length, 1, `um diálogo aberto (achei ${open.length}): ${text(root).slice(0, 300)}`);
  return open[0]!;
};
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "botão ausente");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
}
async function submit(root: MiniDomElement) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário ausente");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const byId = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];

// ---- Usuários --------------------------------------------------------------------------------------------------------
const TENANT = "org-convite";
const PERMISSIONS = ["users.read", "users.manage"];
const PROVISORIA = "Kx7-pQ2m-Zr9w-Lt4v";
const EMAIL = "nova@exemplo.invalid";
const NEW_USER = { id: "33333333-3333-4333-8333-333333333333", name: "Nova Pessoa", email: EMAIL, roles: ["manager"], status: "active", createdAt: "2026-12-25T13:00:00.000Z" };

async function createFromUsersPage(appearance: "A" | "B" | "C", created: Record<string, unknown>) {
  serve({
    "GET /users": () => ({ body: { items: [], pagination: { limit: 200, offset: 0, total: 0 }, viewer: { wholeCompany: true, assignableRoles: ["manager"] } } }),
    "POST /users": () => ({ status: 201, body: { data: { ...NEW_USER, ...created } } }),
    [`POST /auth/users/${NEW_USER.id}/invite`]: () => ({ status: 202, body: { data: { accepted: true } } }),
  });
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions: PERMISSIONS, enabledModules: ["users"], scope: "tenant" }),
  );
  dom.storage.set(`techsol.aparencia.${TENANT}.${mockSession.user.id}`, JSON.stringify({ usuarios: appearance }));
  const view = await mount(h(MemoryRouter, { initialEntries: ["/users"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
  const open = elements(view.container, (el) => el.localName === "button" && /Novo usuário/.test(text(el)))[0];
  await click(open);
  const form = dialog(view.container);
  await type(byId(form, "user-field-name"), "Nova Pessoa");
  await type(byId(form, "user-field-email"), EMAIL);
  await type(byId(form, "user-field-cpf"), "11144477735");
  const role = elements(form, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0]!;
  await act(async () => (propsOf(role).onChange as () => void)());
  // Sem dizer onde a pessoa trabalha, o cadastro não sai.
  await act(async () => (propsOf(byId(form, "user-field-scope-organization")!).onChange as () => void)());
  await submit(form);
  return view;
}

test("T-17 criar usuario avisa o resultado do convite e oferece reenvio", async () => {
  // falha do envio: diálogo, sem provisória, e o reenvio sai da própria janela. Nas três aparências.
  for (const appearance of ["A", "B", "C"] as const) {
    const view = await createFromUsersPage(appearance, { invitation: { status: "failed" }, temporaryPassword: PROVISORIA });
    const result = dialog(view.container);
    assert.equal(result.getAttribute("aria-label"), "Usuário criado, convite não enviado", appearance);
    assert.match(text(result), /O e-mail não saiu\. Reenvie agora ou em alguns minutos\./);
    assert.ok(!text(view.container).includes(PROVISORIA), "provisória só com o envio desligado");
    await click(buttons(result, "Reenviar convite")[0]);
    const confirm = dialog(view.container);
    assert.equal(confirm.getAttribute("aria-label"), "Reenviar convite");
    await click(buttons(confirm, "Reenviar convite")[0]);
    assert.ok(posts().some((call) => call.key === `POST /auth/users/${NEW_USER.id}/invite` && call.body === undefined), "reenvio sem corpo");
    assert.match(text(dialog(view.container)), new RegExp(`Convite reenviado para ${EMAIL}\\.`));
    await click(buttons(dialog(view.container), "Fechar").at(-1));
    assert.equal(dialogs(view.container).length, 0);
    await view.unmount();
  }

  const cases: readonly [status: string, title: string, message: RegExp, resend: boolean][] = [
    ["sent", "Convite enviado", new RegExp(`Enviamos o link de acesso para ${EMAIL}\\. Ele vale por 24 horas\\.`), false],
    ["rate_limited", "Usuário criado, convite não enviado", /O limite de convites por hora foi atingido\. Reenvie mais tarde\./, true],
    ["not_sent_inactive", "Usuário criado inativo", /Depois de ativar, use "Reenviar convite" em Editar usuário\./, false],
    ["estado_novo_do_servidor", "Usuário criado, convite não enviado", /O e-mail não saiu\./, true],
  ];
  for (const [status, title, message, resend] of cases) {
    const view = await createFromUsersPage("A", { invitation: { status } });
    const result = dialog(view.container);
    assert.equal(result.getAttribute("aria-label"), title, status);
    assert.match(text(result), message, status);
    assert.equal(buttons(result, "Reenviar convite").length, resend ? 1 : 0, status);
    await view.unmount();
  }

  const off = await createFromUsersPage("A", { invitation: { status: "disabled" }, temporaryPassword: PROVISORIA });
  assert.equal(dialog(off.container).getAttribute("aria-label"), "Senha provisória");
  assert.ok(text(off.container).includes(PROVISORIA), "envio desligado: a provisória aparece, como antes");
  await off.unmount();
});

const USER: User = { id: NEW_USER.id, name: "Nova Pessoa", email: EMAIL, roles: ["manager"], branchIds: [], status: "active", createdAt: NEW_USER.createdAt };
const CONTEXT = { token: "tok", tenantId: TENANT, permissions: PERMISSIONS };

test("T-18 reenviar convite mostra a mensagem fixa de cada resposta", async () => {
  const cases: readonly [name: string, reply: Reply, message: string][] = [
    ["202", { status: 202, body: { data: { accepted: true } } }, `Convite reenviado para ${EMAIL}.`],
    ["429", { status: 429, reason: "delivery_rate_limited" }, "Muitos convites agora. Tente de novo mais tarde."],
    ["503", { status: 503, reason: "delivery_unavailable" }, "O envio de e-mail não está disponível agora."],
    ["404", { status: 404, reason: "user_not_found" }, "Você não pode convidar este usuário."],
    ["403", { status: 403, reason: "target_not_manageable" }, "Você não pode convidar este usuário."],
    ["409 pendência", { status: 409, reason: "invitation_not_pending" }, "Este usuário já criou a senha. Use Redefinir senha."],
    ["409 inativo", { status: 409, reason: "inactive_account" }, "Este usuário está inativo. Ative antes de reenviar."],
    ["rede", { network: true }, "Não foi possível reenviar agora. Tente de novo."],
  ];
  for (const [name, reply, message] of cases) {
    serve({ [`POST /auth/users/${USER.id}/invite`]: () => reply });
    const view = await mount(h(UserFormModal, { user: USER, context: CONTEXT, onClose: () => {}, onSaved: () => assert.fail("não salvou") }));
    await click(buttons(view.container, "Reenviar o convite de Nova Pessoa")[0]);
    assert.equal(posts().length, 0, "nada sai antes de confirmar");
    await click(buttons(dialog(view.container), "Reenviar convite")[0]);
    assert.ok(text(dialog(view.container)).includes(message), `${name}: ${text(dialog(view.container))}`);
    assert.ok(!text(view.container).includes("7f3a"), `${name}: a mensagem do servidor não aparece`);
    assert.equal(posts().length, 1, name);
    await view.unmount();
  }

  // O botão fica no Editar usuário (também para quem não vê a empresa inteira: o servidor decide) e não no cadastro novo.
  serve({});
  const restricted = await mount(h(UserFormModal, { user: USER, context: CONTEXT, wholeCompany: false, onClose: () => {}, onSaved: () => {} }));
  assert.equal(buttons(restricted.container, "Reenviar o convite de Nova Pessoa").length, 1);
  await restricted.unmount();
  // Fora do alcance de quem edita (o servidor diz `manageable: false`), o reenvio nem aparece.
  const out = await mount(h(UserFormModal, { user: { ...USER, manageable: false }, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.equal(buttons(out.container, "Reenviar o convite de Nova Pessoa").length, 0);
  await out.unmount();
  const creating = await mount(h(UserFormModal, { user: null, context: CONTEXT, onClose: () => {}, onSaved: () => {} }));
  assert.equal(buttons(creating.container, "Reenviar convite").length, 0);
  await creating.unmount();
});

// ---- console da plataforma -------------------------------------------------------------------------------------------
const ORGANIZATION = { id: "org-nova", name: "Organização Nova" };
// Decisão do dono (Q1 = A): e-mail que falha → avisa e oferece "Reenviar convite", sem senha. A plataforma reenvia
// pela rota da organização indicada (P-1240).
const ADMIN_FAILED = "Administrador criado, mas o convite não foi enviado. Reenvie agora ou em alguns minutos.";
const ADMIN_LIMITED = "Administrador criado, mas o limite de convites por hora foi atingido. Reenvie mais tarde.";
const ADMIN_MESSAGE = { failed: ADMIN_FAILED, rate_limited: ADMIN_LIMITED, sent: `Convite enviado para ${EMAIL}.` } as const;

test("T-19 console avisa quando o convite do administrador nao saiu", async () => {
  serve({});
  for (const status of ["failed", "rate_limited", "sent"] as const) {
    let done = 0;
    const view = await mount(
      h(OrganizationAdminDialog, {
        organization: ORGANIZATION as never,
        onClose: () => {},
        onDone: () => void (done += 1),
        onConfirm: async () => ({ user: { id: "u1", name: "Ada Admin", email: EMAIL }, invitation: { status } }),
      }),
    );
    const inputs = elements(view.container, (el) => el.localName === "input");
    await type(inputs[0], "Ada Admin");
    await type(inputs[1], EMAIL);
    await act(async () => (propsOf(inputs[2]).onChange as () => void)());
    await click(buttons(view.container, "Criar administrador")[0]);
    assert.equal(done, 0, `${status}: a janela não fecha calada`);
    assert.ok(text(dialog(view.container)).includes(ADMIN_MESSAGE[status]), status);
    assert.equal(buttons(view.container, "Reenviar convite").length, status === "sent" ? 0 : 1, status);
    assert.ok(!text(view.container).includes("Esqueci minha senha"), status);
    await click(buttons(dialog(view.container), "Fechar").at(-1));
    assert.equal(done, 1, status);
    await view.unmount();
  }

  // a outra porta: a organização nova criada já com o administrador.
  // A leitura da organização recém-criada não é o assunto aqui (a falha dela a tela ignora).
  serve({ [`GET /platform/tenants/${ORGANIZATION.id}`]: () => ({ status: 500 }) });
  const provisioning = { group: { status: "done" }, costCenter: { status: "done" }, profile: { status: "skipped" }, subscription: { status: "skipped" }, admin: { status: "done" } } as const;
  for (const [status, message] of [["failed", ADMIN_FAILED], ["sent", `Convite enviado para ${EMAIL}.`]] as const) {
    const view = await mount(
      h(NewOrganizationResultView, { result: { organization: ORGANIZATION as never, provisioning, invitation: { status } }, onClose: () => {}, adminEmail: EMAIL }),
    );
    assert.ok(text(view.container).includes(message), status);
    assert.ok(!text(view.container).includes("Esqueci minha senha"), status);
    assert.equal(buttons(view.container, "Reenviar convite").length, 0, "sem a identidade não há o que reenviar");
    await view.unmount();
  }
});

test("P-1240 a plataforma reenvia o convite do administrador da organização indicada", async () => {
  const route = `POST /platform/tenants/${ORGANIZATION.id}/admin-user/u9/invite`;
  const provisioning = { group: { status: "done" }, costCenter: { status: "done" }, profile: { status: "skipped" }, subscription: { status: "skipped" }, admin: { status: "done" } } as const;
  const cases = [
    [{ status: 202, body: { data: { accepted: true } } }, `Convite reenviado para ${EMAIL}.`, 0],
    [{ status: 429 }, "Muitos convites agora. Tente de novo mais tarde.", 1],
  ] as const;
  for (const [reply, message, again] of cases) {
    serve({ [`GET /platform/tenants/${ORGANIZATION.id}`]: () => ({ status: 500 }), [route]: () => reply });
    const view = await mount(
      h(NewOrganizationResultView, { result: { organization: ORGANIZATION as never, provisioning, invitation: { status: "failed" }, adminUserId: "u9" }, onClose: () => {}, adminEmail: EMAIL }),
    );
    await click(buttons(view.container, "Reenviar convite")[0]);
    assert.deepEqual(posts().map((call) => call.key), [route]);
    assert.ok(text(view.container).includes(message), message);
    assert.equal(buttons(view.container, "Reenviar convite").length, again, message);
    await view.unmount();
  }
});

// ---- o link do e-mail e o login --------------------------------------------------------------------------------------
test("T-20 login diz senha criada depois do convite e senha alterada depois da recuperacao", async () => {
  dom.storage.clear();
  serve({
    "POST /auth/invitations/accept": () => ({ body: { data: { invitation_accepted: true, revoked_sessions: 0 } } }),
    "POST /auth/password-recovery/complete": () => ({ body: { data: { password_recovered: true, revoked_sessions: 0 } } }),
  });
  // o estado de navegação que sobra no login: recarregar a página lê este estado.
  let loginState: unknown;
  const Probe = () => {
    loginState = useLocation().state;
    return null;
  };
  for (const [kind, path, aviso, message] of [
    ["invitation", "/accept-invitation", "senha-criada", PASSWORD_CREATED_NOTICE],
    ["recovery", "/reset-password", "senha-alterada", PASSWORD_CHANGED_NOTICE],
  ] as const) {
    Object.assign(dom.win.location, { pathname: path, hash: "#t=token-de-teste" });
    const view = await mount(
      h(
        MemoryRouter,
        { initialEntries: [path] },
        h(AuthProvider, null, h(Routes, null, h(Route, { path, element: h(AccountLinkPage, { kind }) }), h(Route, { path: "/login", element: h(React.Fragment, null, h(LoginPage), h(Probe)) }))),
      ),
    );
    const fields = elements(view.container, (el) => el.localName === "input");
    await type(fields[0], "Senha-nova-123");
    await type(fields[1], "Senha-nova-123");
    await submit(view.container);
    const notices = elements(view.container, (el) => el.getAttribute("data-aviso") !== null);
    assert.deepEqual(notices.map((el) => el.getAttribute("data-aviso")), [aviso], kind);
    assert.equal(text(notices[0]!), message);
    assert.equal(loginState, null, `${kind}: o aviso sai do histórico (recarregar não o repete)`);
    await view.unmount();
  }
  assert.equal(PASSWORD_CREATED_NOTICE, "Senha criada. Entre com a sua senha.");
});
