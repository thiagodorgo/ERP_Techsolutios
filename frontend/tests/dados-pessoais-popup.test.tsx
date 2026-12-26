import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, type MiniDomElement } from "./helpers/mini-dom";

// B-CADASTROS-COMPLETOS F11a (tela) — a janela dos dados pessoais: antes e depois do prazo, envio parcial, cada recusa e a
// troca da sessão. A janela REAL, com os provedores reais; só o `fetch` é dublado.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const PRAZO = "2030-01-02T12:00:00.000Z"; // 09:00 em São Paulo
const ALL = ["name", "email", "cpf", "phone"]; // a ordem em que a entrada guarda

type Call = { method: string; path: string; body: Record<string, unknown> | null; authorization: string };
type Reply = { status: number; body: unknown } | "offline";
let calls: Call[] = [];
let me: Reply = { status: 200, body: { data: { personalData: null } } };
let patch: Reply = "offline";

globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const path = String(url).replace("/api/v1", "");
  calls.push({
    method: init.method ?? "GET",
    path,
    body: typeof init.body === "string" ? JSON.parse(init.body) : null,
    authorization: (init.headers as Record<string, string> | undefined)?.Authorization ?? "",
  });
  const reply = path === "/users/me/personal-data" ? patch : me;
  if (reply === "offline") throw new TypeError("fetch failed");
  return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PersonalDataGate } = await import("../src/modules/personal-data/PersonalDataGate");
const { getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { apiData } = await import("../src/services/api/client");
const { loginWithJwt } = await import("../src/modules/auth/auth.adapter");

const session = (extra: Record<string, unknown>) => ({
  provider: "local-jwt",
  accessToken: "token-antigo",
  tokenType: "Bearer",
  expiresAt: "2030-01-01T00:00:00.000Z",
  tenant: { id: "org-1", name: "Organização de teste" },
  user: { id: "u-1", name: "Pessoa de Teste", email: "pessoa@example.com", cognitoSubject: "local:u-1", roles: [], backendRoles: [], permissions: [], status: "active" },
  mustChangePassword: false,
  ...extra,
});

const settle = async () => {
  for (let round = 0; round < 4; round += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 1)));
};

async function mount(personalData: unknown, extra: Record<string, unknown> = {}) {
  calls = [];
  dom.storage.clear();
  setStoredAuthSession(session({ personalData, ...extra }) as never);
  if (personalData) me = { status: 200, body: { data: { personalData } } };
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de teste", tenantStatus: "active", branchId: "org-1", branchName: "Organização de teste", role: "Operador Logistico", permissions: [], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  await act(async () => {
    root.render(
      createElement(MemoryRouter, { initialEntries: ["/dashboard"] },
        createElement(AuthProvider, null, createElement(TenantProvider, null, createElement(PersonalDataGate)))),
    );
  });
  await settle();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const view = {
    text: () => container.textContent,
    dialog: () => all((el) => el.getAttribute("role") === "dialog")[0],
    // O React grava `name` como propriedade do nó, não como atributo: a leitura é pelas propriedades.
    fields: () => all((el) => el.localName === "input").map((el) => propsOf(el).name as string),
    input: (name: string) => all((el) => el.localName === "input" && propsOf(el).name === name)[0]!,
    button: (label: string) => all((el) => el.localName === "button" && (el.textContent === label || el.getAttribute("aria-label") === label))[0],
    async type(name: string, value: string) {
      await act(async () => (propsOf(view.input(name)).onChange as (e: unknown) => void)({ target: { value } }));
    },
    async click(label: string) {
      await act(async () => view.button(label)!.click());
      await settle();
    },
    async submit() {
      const form = all((el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }));
      await settle();
    },
    async escape() {
      const form = all((el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onKeyDown as (e: unknown) => void)({ key: "Escape", stopPropagation() {}, preventDefault() {} }));
      await settle();
    },
    async close() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
  return view;
}

const patches = () => calls.filter((call) => call.method === "PATCH");

test("antes do prazo: só os campos que faltam, prazo em São Paulo, e dá para completar depois", async () => {
  for (const way of ["Completar depois", "Fechar", "escape"]) {
    const view = await mount({ falta: ["cpf", "phone"], prazoEm: PRAZO, bloqueado: false });
    assert.deepEqual(view.fields(), ["cpf", "phone"]);
    assert.match(view.text(), /02\/01\/2030 às 09:00/);
    assert.match(view.text(), /horário de São Paulo/);
    if (way === "escape") await view.escape();
    else await view.click(way);
    assert.equal(view.dialog(), undefined, way);
    assert.equal(getStoredAuthSession()?.personalData?.adiado, true);
    await view.close();
  }
});

test("sem pendência, ou com senha provisória, a janela não abre e nada é perguntado", async () => {
  for (const view of [
    await mount(null),
    await mount({ falta: ALL, prazoEm: null, bloqueado: false }, { mustChangePassword: true }),
  ]) {
    assert.equal(view.dialog(), undefined);
    assert.equal(calls.length, 0);
    await view.close();
  }
});

test("depois do prazo: não fecha; só completar ou sair", async () => {
  const view = await mount({ falta: ALL, prazoEm: "2020-01-02T12:00:00.000Z", bloqueado: true, adiado: true });
  assert.deepEqual(view.fields(), ["name", "email", "cpf", "phone"]);
  assert.match(view.text(), /O prazo terminou/);
  assert.equal(view.button("Fechar"), undefined);
  assert.equal(view.button("Completar depois"), undefined);
  await view.escape();
  assert.ok(view.dialog());
  await view.click("Sair");
  assert.equal(getStoredAuthSession(), null);
  assert.equal(view.dialog(), undefined);
  await view.close();
});

test("o servidor recusa uma tela porque o prazo passou: a janela volta e fica obrigatória", async () => {
  const view = await mount({ falta: ["cpf"], prazoEm: PRAZO, bloqueado: false });
  await view.click("Completar depois");
  me = { status: 403, body: { error: { code: "personal_data_restricted" } } };
  await act(async () => void (await apiData("/me").catch(() => undefined)));
  await settle();
  assert.deepEqual(view.fields(), ["cpf"]);
  assert.equal(view.button("Completar depois"), undefined);
  assert.equal(getStoredAuthSession()?.personalData?.bloqueado, true);
  await view.close();
});

test("envio parcial: vai só o que foi preenchido, em dígitos, e ficam os campos que ainda faltam", async () => {
  const view = await mount({ falta: ["cpf", "phone"], prazoEm: PRAZO, bloqueado: false });
  patch = { status: 200, body: { data: { completed: false, personalData: { falta: ["cpf"], prazoEm: PRAZO, bloqueado: false } } } };
  await view.type("phone", "11987654321");
  assert.equal(view.input("phone").value, "(11) 98765-4321");
  await view.submit();
  assert.deepEqual(patches().map((call) => call.body), [{ phone: "11987654321" }]);
  assert.deepEqual(view.fields(), ["cpf"]);
  assert.match(view.text(), /Dados salvos\. Ainda falta: CPF\./);
  assert.equal(getStoredAuthSession()?.accessToken, "token-antigo");
  await view.close();
});

test("conferência antes de enviar: CPF e celular errados, ou tudo vazio, não chamam o servidor", async () => {
  const view = await mount({ falta: ["cpf", "phone"], prazoEm: PRAZO, bloqueado: false });
  await view.submit();
  assert.match(view.text(), /Preencha pelo menos um dos campos/);
  await view.type("cpf", "11111111111");
  await view.type("phone", "119");
  await view.submit();
  assert.match(view.text(), /CPF inválido/);
  assert.match(view.text(), /Informe o DDD e o número/);
  assert.equal(view.input("cpf").getAttribute("aria-invalid"), "true");
  assert.equal(patches().length, 0);
  await view.close();
});

test("cada recusa do servidor vira uma frase, e o que foi digitado continua", async () => {
  const cases: [Reply, RegExp][] = [
    [{ status: 422, body: { error: { code: "cpf_invalido", reason: "cpf_invalido" } } }, /CPF inválido/],
    [{ status: 409, body: { error: { code: "cpf_already_used", reason: "cpf_already_used" } } }, /já está cadastrado para outra pessoa da organização/],
    [{ status: 422, body: { error: { code: "invalid_personal_data", reason: "invalid_personal_data" } } }, /Algum dado não foi aceito/],
    [{ status: 500, body: {} }, /não conseguiu salvar agora/],
    ["offline", /Não foi possível falar com o sistema/],
  ];
  const view = await mount({ falta: ["cpf"], prazoEm: PRAZO, bloqueado: false });
  await view.type("cpf", "52998224725");
  for (const [reply, message] of cases) {
    patch = reply;
    await view.submit();
    assert.match(view.text(), message);
    assert.equal(view.input("cpf").value, "529.982.247-25");
  }
  await view.close();
});

test("o e-mail aparece só para leitura, com a confirmação e a quem pedir a correção", async () => {
  const view = await mount({ falta: ["email", "cpf"], prazoEm: PRAZO, bloqueado: false });
  assert.equal(propsOf(view.input("email")).readOnly, true);
  assert.equal(propsOf(view.input("cpf")).readOnly, false);
  assert.equal(view.input("email").value, "pessoa@example.com");
  assert.match(view.text(), /Este é o seu e-mail de entrada/);
  assert.match(view.text(), /fale com quem administra os usuários/);
  patch = { status: 422, body: { error: { code: "email_confirmation_mismatch", reason: "email_confirmation_mismatch" } } };
  await view.submit();
  assert.deepEqual(patches()[0]!.body, { email: "pessoa@example.com" });
  assert.match(view.text(), /Este não é mais o seu e-mail de entrada/);
  assert.equal(getStoredAuthSession()?.user.email, "pessoa@example.com");
  await view.close();
});

test("cadastro já completado em outro aparelho: antes do prazo a janela sai; bloqueada, pede para entrar de novo", async () => {
  const refusal: Reply = { status: 409, body: { error: { code: "personal_data_not_pending", reason: "personal_data_not_pending" } } };
  for (const bloqueado of [false, true]) {
    const view = await mount({ falta: ["cpf"], prazoEm: PRAZO, bloqueado });
    patch = refusal;
    await view.type("cpf", "52998224725");
    await view.submit();
    if (bloqueado) assert.match(view.text(), /já está completo\. Saia e entre de novo/);
    else assert.equal(view.dialog(), undefined);
    assert.equal(getStoredAuthSession()?.personalData?.bloqueado ?? null, bloqueado ? true : null);
    await view.close();
  }
});

test("completou: a sessão nova substitui a atual sem derrubar a pessoa", async () => {
  const view = await mount({ falta: ALL, prazoEm: "2020-01-02T12:00:00.000Z", bloqueado: true });
  patch = {
    status: 200,
    body: {
      data: {
        completed: true,
        personalData: { falta: [], prazoEm: null, bloqueado: false },
        session: { accessToken: "token-novo", access_token: "token-novo", expiresIn: 900, roles: ["manager"], permissions: ["work_orders:read"], must_change_password: false },
      },
    },
  };
  await view.type("cpf", "529.982.247-25");
  await view.type("phone", "(11) 3456-7890");
  await view.submit();
  assert.deepEqual(patches()[0]!.body, { name: "Pessoa de Teste", email: "pessoa@example.com", cpf: "52998224725", phone: "1134567890" });
  assert.equal(patches()[0]!.authorization, "Bearer token-antigo");
  const stored = getStoredAuthSession()!;
  assert.equal(stored.accessToken, "token-novo");
  assert.equal(stored.personalData, null);
  assert.deepEqual(stored.user.backendRoles, ["manager"]);
  assert.ok(stored.user.permissions.includes("work_orders:read"));
  const context = JSON.parse(dom.storage.get("erp-techsolutions.active-context")!) as { permissions: string[] };
  assert.ok(context.permissions.includes("work_orders:read"));
  assert.match(view.text(), /O seu cadastro está completo/);
  await view.click("Continuar");
  assert.equal(view.dialog(), undefined);
  await view.close();
});

test("a entrada guarda a pendência que o servidor informa", async () => {
  me = {
    status: 200,
    body: {
      data: {
        authenticated: true, access_token: "t", tokenType: "Bearer", expiresIn: 900, must_change_password: false, roles: [], permissions: [],
        tenant: { id: "org-1", name: "Organização de teste" }, user: { id: "u-1", name: "Pessoa de Teste", email: "pessoa@example.com", status: "active" },
        personalData: { falta: ["cpf", "outro"], prazoEm: PRAZO, bloqueado: false },
      },
    },
  };
  const entered = await loginWithJwt({ tenantId: "org-1", email: "pessoa@example.com", password: "x" });
  assert.deepEqual(entered.personalData, { falta: ["cpf"], prazoEm: PRAZO, bloqueado: false });
});
