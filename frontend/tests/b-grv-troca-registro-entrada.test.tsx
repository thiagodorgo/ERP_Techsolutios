import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1b) — quem ENTRA em outra organização (senha, segundo fator, cadastro do segundo fator) ou
// troca e não tem tela nela: a tela da anterior não fica, nesta aba nem em outra, e nada digitado nela é gravado na nova.
// `App` real e servidor dublado pelo contrato, com a recusa que a API faz. A "outra aba" recebe, na ordem, as gravações que
// a entrada REAL fez no armazenamento (gravadas em fita e repetidas como eventos do navegador), nunca uma sequência à mão.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
let assigned: string | null = null;
Object.assign(dom.win.location, { assign: (to: string) => void (assigned = to) });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");
const { fixtureNavigationMenu: getMockNavigationMenu } = await import("./helpers/fixture-menu");
const { ApiError, apiBlobRequest, apiFormDataRequest, apiRequest } = await import("../src/services/api/client");
const { screenOrganization, setScreenOrganization } = await import("../src/services/api/screen-organization");

type Json = Record<string, any>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const h = React.createElement;
const turn = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
async function until(what: string, done: () => unknown, limitMs = 60_000) {
  for (const limit = Date.now() + limitMs; !done() && Date.now() < limit; ) await turn();
  assert.ok(done(), `não aconteceu: ${what} (em ${location})`);
}
const settle = async (rounds = 10) => {
  for (let round = 0; round < rounds; round += 1) await turn();
};

// ── sessões, e o servidor pelo contrato ─────────────────────────────────────────────────────────────────────────
const SESSION_KEY = "erp-techsolutions.auth-session";
const CONTEXT_KEY = "erp-techsolutions.active-context";
const PERSON = "11111111-1111-4111-8111-111111111111";
const SCREEN = `/fleet/statement/${PERSON}`;
const PERMISSIONS = ["dashboard:read", "professional_statements:read", "professional_statements:create", "screen:fleet.statement", "screen:fleet.statementDetail"];
const sessionOf = (organization: string, user = "u-1") => ({
  ...mockSession,
  provider: "local-jwt",
  accessToken: `tok-${organization}-${user}`,
  refreshToken: `ref-${organization}`,
  tenant: { id: organization, name: organization },
  mustChangePassword: false,
  user: { ...mockSession.user, id: user, roles: ["Gestor"], backendRoles: ["manager"], permissions: PERMISSIONS },
});
const contextOf = (organization: string) => ({ tenantId: organization, tenantName: organization, tenantStatus: "active", branchId: organization, branchName: organization, role: "Gestor", permissions: PERMISSIONS, enabledModules: [], scope: "tenant" });
const entryPayload = (organization: string, user: string) => ({
  data: {
    authenticated: true,
    access_token: `tok-${organization}-${user}`,
    token_type: "Bearer",
    expires_in: 900,
    refresh_token: `ref-${organization}`,
    refresh_expires_at: new Date(Date.now() + 3600e3).toISOString(),
    session_id: "s-nova",
    user: { id: user, tenant_id: organization, email: "pessoa@empresa.example", name: "Outra Pessoa", status: "active" },
    tenant: { id: organization, name: organization },
    roles: [{ id: "r1", key: "manager", name: "Gestor" }],
    permissions: PERMISSIONS,
    must_change_password: false,
    recovery_codes: [],
  },
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = { readonly method: string; readonly path: string; readonly token: string; readonly screen: string | null; readonly body: Json | null };
let calls: Call[] = [];
/** O que o servidor aceitou gravar, com a sessão que gravou. */
let saved: string[] = [];
let routes: (call: Call) => Response | Promise<Response> | undefined = () => undefined;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  const call: Call = {
    method: init?.method ?? "GET",
    path: String(input).replace(/^.*\/api\/v1/, ""),
    token: (headers.get("Authorization") ?? "").replace("Bearer ", ""),
    screen: headers.get("X-Screen-Organization"),
    body: typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : null,
  };
  calls.push(call);
  const answer = await routes(call);
  if (answer) return answer;
  // A tela só abre o que o servidor concede: o menu declara as mesmas telas da pessoa.
  if (call.path.startsWith("/navigation/menu")) return json(200, { data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: PERMISSIONS.filter((key) => key.startsWith("screen:")) } });
  if (call.method === "POST" && call.path === "/professional-statements") {
    if (call.screen && !call.token.startsWith(`tok-${call.screen}-`)) return json(409, { error: { code: "ORGANIZATION_CHANGED", reason: "screen_organization_mismatch", message: "x" } });
    saved.push(`${call.token}: ${call.body?.description}`);
    return json(201, { data: {} });
  }
  if (call.path.startsWith("/operator-profiles")) return json(200, { data: [{ id: PERSON, displayName: "PESSOA DA ORG 1", isActive: true }], pagination: { total: 1 } });
  if (call.path.startsWith("/professional-statements")) return json(200, { data: { operator_profile_id: PERSON, professional_name: "PESSOA DA ORG 1", summary: {}, items: [], pagination: { total: 0, limit: 100, offset: 0 } } });
  if (call.path === "/me/tenants") return json(200, { data: ["org-1", "org-2"].map((id) => ({ tenant: { id, name: `Empresa ${id}`, status: "active" }, user: { id: "u-1", roles: ["manager"], status: "active" } })) });
  return json(200, { data: [] });
}) as typeof fetch;

/** Navegador e servidor limpos, no começo de cada cenário (nunca entre os passos dele). */
function reset() {
  calls = [];
  saved = [];
  assigned = null;
  routes = () => undefined;
  setScreenOrganization(null);
  dom.storage.clear();
}

// ── a tela ──────────────────────────────────────────────────────────────────────────────────────────────────────
let location = "";
let go: (to: string) => void = () => undefined;
function Probe() {
  location = useLocation().pathname;
  go = useNavigate();
  return null;
}
function startInOrgOne() {
  dom.storage.set(SESSION_KEY, JSON.stringify(sessionOf("org-1")));
  dom.storage.set(CONTEXT_KEY, JSON.stringify(contextOf("org-1")));
}
async function withApp(address: string, run: (page: MiniDomElement) => Promise<void>) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [address] }, h(App), h(Probe)) as never));
    await run(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}
const tag = (root: MiniDomElement, name: string) => elements(root, (el) => el.localName === name);
const button = (root: MiniDomElement, label: RegExp) => tag(root, "button").find((el) => label.test(`${text(el).trim()}|${el.getAttribute("aria-label") ?? ""}`));
async function press(root: MiniDomElement, label: RegExp) {
  const el = button(root, label);
  assert.ok(el, `botão ${label} ausente em ${location}: ${text(root).slice(0, 300)}`);
  await act(async () => el.click());
  await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value, checked: true } }));
}
async function submit(root: MiniDomElement) {
  const form = tag(root, "form")[0];
  assert.ok(form, "formulário ausente");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const adjustment = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === "Novo ajuste no extrato")[0];
const TYPED = "DIGITADO NA ORG 1";
/** Abre o ajuste e digita. Sem a janela (a tela não é a da organização 1), não há o que digitar. */
async function typeAdjustment(root: MiniDomElement) {
  await press(root, /Novo ajuste/);
  const dialog = adjustment(root)!;
  await type(elements(dialog, (el) => el.localName === "input" && propsOf(el).inputMode === "decimal")[0], "250,00");
  await type(tag(dialog, "textarea")[0], TYPED);
}
/** O que a pessoa consegue fazer com o que ficou na tela: se a janela ainda existe, ela salva. */
async function saveWhatIsLeft(root: MiniDomElement) {
  const dialog = adjustment(root);
  if (dialog) await submit(dialog);
}

// ── as portas de entrada ────────────────────────────────────────────────────────────────────────────────────────
type Door = { readonly name: string; readonly organization: string; readonly user: string; readonly enter: (root: MiniDomElement) => Promise<void> };
const fillLogin = async (root: MiniDomElement) => {
  await type(tag(root, "input").find((el) => propsOf(el).type === "email"), "pessoa@empresa.example");
  await type(tag(root, "input").find((el) => propsOf(el).type === "password"), "Senha-de-teste");
  await submit(root);
};
const challenge = (code: string) => json(401, { error: { code, challenge_token: "desafio", challenge_expires_in: 300, methods: ["totp"] } });
const DOORS: readonly Door[] = [
  { name: "senha", organization: "org-2", user: "u-2", enter: fillLogin },
  {
    name: "segundo fator",
    organization: "org-2",
    user: "u-2",
    enter: async (root) => {
      await fillLogin(root);
      await type(tag(root, "input")[0], "123456");
      await submit(root);
    },
  },
  {
    name: "cadastro do segundo fator",
    organization: "org-2",
    user: "u-2",
    enter: async (root) => {
      await fillLogin(root);
      await type(tag(root, "input")[0], "123456");
      await submit(root);
      assert.equal(tag(root, "input").filter((el) => propsOf(el).type === "checkbox").length, 0);
    },
  },
  { name: "senha, mesma organização e outra pessoa", organization: "org-1", user: "u-9", enter: fillLogin },
];
function openDoor(door: Door) {
  const entered = () => json(200, entryPayload(door.organization, door.user));
  routes = (call) => {
    if (call.path === "/auth/login") return door.name === "segundo fator" ? challenge("MFA_REQUIRED") : door.name === "cadastro do segundo fator" ? challenge("MFA_ENROLLMENT_REQUIRED") : entered();
    if (call.path === "/auth/mfa/challenge/enroll") return json(200, { data: { secret: "ABCDEFGH", otpauth_uri: "otpauth://totp/x" } });
    if (call.path === "/auth/mfa/verify" || call.path === "/auth/mfa/challenge/confirm") return entered();
    return undefined;
  };
}

type Write = { readonly key: string; readonly value: string | null };
/** Grava em fita tudo o que `run` fez no armazenamento do navegador, na ordem. */
async function recordStorage(run: () => Promise<void>): Promise<Write[]> {
  const tape: Write[] = [];
  const { setItem, removeItem } = dom.win.localStorage;
  dom.win.localStorage.setItem = (key, value) => {
    tape.push({ key, value: String(value) });
    setItem(key, value);
  };
  dom.win.localStorage.removeItem = (key) => {
    tape.push({ key, value: null });
    removeItem(key);
  };
  try {
    await run();
  } finally {
    Object.assign(dom.win.localStorage, { setItem, removeItem });
  }
  return tape;
}

test("T-17 entrar em outra organização fecha a tela da anterior nesta aba e na outra", async (t) => {
  for (const door of DOORS) {
    await t.test(door.name, async (t) => {
      // A entrada real, na aba que tinha a organização 1.
      reset();
      startInOrgOne();
      openDoor(door);
      let landed = "";
      const tape = await recordStorage(() =>
        withApp("/login", async (page) => {
          await until("a tela de entrada", () => tag(page, "form").length > 0);
          await door.enter(page);
          landed = assigned ?? location;
        }),
      );
      assert.equal(landed, "/select-context", "depois de entrar, a pessoa escolhe a organização");
      assert.equal((JSON.parse(dom.storage.get(SESSION_KEY)!) as Json).tenant.id, door.organization, "a sessão é a nova");

      await t.test("nesta aba, voltar ao endereço da organização 1 leva à escolha", async () => {
        assert.equal(dom.storage.has(CONTEXT_KEY), false, "a organização anterior não fica guardada com a sessão nova");
        await withApp(SCREEN, async (page) => {
          await until("a tela pedida ou a escolha", () => location === "/select-context" || button(page, /Novo ajuste/));
          assert.equal(location, "/select-context");
        });
      });

      // OUTRA aba, com texto digitado na organização 1, recebe as mesmas gravações na mesma ordem
      reset();
      startInOrgOne();
      await t.test("na outra aba, o que estava digitado não é gravado", () => withApp(SCREEN, async (page) => {
        await until("o extrato", () => button(page, /Novo ajuste/));
        await settle();
        await typeAdjustment(page);
        let mixed = false;
        for (const { key, value } of tape) {
          const before = dom.storage.get(key) ?? null;
          if (before === value) continue; // o navegador só avisa quando o valor muda
          await act(async () => {
            if (value === null) dom.storage.delete(key);
            else dom.storage.set(key, value);
            dom.win.dispatchEvent({ type: "storage", key, newValue: value } as never);
          });
          const session = JSON.parse(dom.storage.get(SESSION_KEY)!) as Json;
          if (session.user.id !== "u-1") mixed ||= Boolean(adjustment(page));
        }
        await saveWhatIsLeft(page);
        assert.deepEqual(saved, [], "o digitado na organização 1 foi gravado com a sessão nova");
        assert.equal(mixed, false, "a sessão nova chegou com a tela da anterior ainda aberta");
        assert.doesNotMatch(text(page), /PESSOA DA ORG 1/);
        await until("a escolha da organização", () => location === "/select-context", 5_000);
      }));
    });
  }
});

test("T-18 troca recusada por perfil sem tela não deixa a organização anterior", async () => {
  reset();
  startInOrgOne();
  routes = (call) => {
    if (call.path !== "/auth/active-tenant") return undefined;
    const { data } = entryPayload("org-2", "u-2");
    return json(200, { data: { ...data, roles: ["sem-tela"], permissions: ["profile:read"] } });
  };
  await withApp("/select-context", async (page) => {
    await until("as organizações", () => button(page, /Empresa org-2/));
    await press(page, /Empresa org-2/);
    assert.match(text(page), /Seu perfil não possui telas associadas\./, "a pessoa sabe por que não entrou");
    assert.equal((JSON.parse(dom.storage.get(SESSION_KEY)!) as Json).tenant.id, "org-2", "a sessão já é a da organização 2");
    assert.equal(dom.storage.has(CONTEXT_KEY), false, "a organização 1 não continua guardada");
    await act(async () => go(SCREEN));
    await until("a tela pedida ou a escolha", () => location === "/select-context" || button(page, /Novo ajuste/) || /Acesso não autorizado/.test(text(page)));
    await settle();
    assert.equal(location, "/select-context", "o endereço da organização 1 leva à escolha");
  });
});

test("T-19 todo pedido leva a organização da tela, também na repetição depois do 401", async (t) => {
  const last = () => calls.at(-1)!;
  const storeSession = (organization: string) => dom.storage.set(SESSION_KEY, JSON.stringify(sessionOf(organization)));

  await t.test("com e sem organização nas opções; envio de arquivo; leitura de arquivo", async () => {
    reset();
    storeSession("org-1");
    setScreenOrganization("org-1");
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      await apiRequest("/x", { method });
      assert.equal(last().screen, "org-1", `${method} sem organização nas opções`);
      await apiRequest("/x", { method, tenantId: "org-1" });
      assert.equal(last().screen, "org-1", `${method} com organização nas opções`);
    }
    await apiFormDataRequest("/x", { body: new FormData() });
    assert.equal(last().screen, "org-1", "envio de arquivo");
    await apiBlobRequest("/x");
    assert.equal(last().screen, "org-1", "leitura de arquivo");
    setScreenOrganization(null);
    await apiRequest("/x", { method: "POST" });
    assert.equal(last().screen, null, "tela sem organização não manda o cabeçalho");
  });

  await t.test("a organização é a da tela aberta: acompanha a troca e some na saída", async () => {
    reset();
    startInOrgOne();
    await withApp(SCREEN, async (page) => {
      await until("o extrato", () => button(page, /Novo ajuste/));
      const reads = calls.filter((call) => call.path.startsWith("/professional-statements"));
      assert.ok(reads.length > 0 && reads.every((call) => call.screen === "org-1"), "a primeira leitura da tela já leva a organização");
      for (const [value, expected] of [[JSON.stringify(contextOf("org-2")), "org-2"], [null, null]] as const) {
        await act(async () => dom.win.dispatchEvent({ type: "storage", key: CONTEXT_KEY, newValue: value } as never));
        assert.equal(screenOrganization(), expected);
      }
    });
  });

  for (const tenantId of [undefined, "org-1"] as const) {
    await t.test(`outra aba troca a sessão guardada durante a renovação: o pedido não se repete (${tenantId ? "com" : "sem"} organização nas opções)`, async () => {
      reset();
      storeSession("org-1");
      setScreenOrganization("org-1");
      routes = (call) => {
        if (call.path === "/auth/refresh") {
          // A renovação que volta é da sessão antiga: é descartada, e a sessão da organização 2 fica como a outra aba deixou.
          storeSession("org-2");
          setScreenOrganization("org-2");
          return json(200, { data: { access_token: "tok-org-1-renovado", token_type: "Bearer", expires_in: 900, refresh_token: "ref-org-1-renovado" } });
        }
        return call.path === "/professional-statements" ? json(401, { error: { code: "INVALID_TOKEN" } }) : undefined;
      };
      const failure = await apiRequest("/professional-statements", { method: "POST", body: { description: TYPED }, tenantId }).then(() => null, (error: unknown) => error);
      const sent = calls.filter((call) => call.path === "/professional-statements").map((call) => [call.screen, call.token]);
      assert.deepEqual(sent, [["org-1", "tok-org-1-u-1"]], "nenhuma repetição com a sessão da organização 2");
      assert.deepEqual(saved, [], "o pedido da organização 1 não foi gravado na 2");
      assert.ok(failure instanceof ApiError);
      assert.equal(failure.status, 409);
      assert.equal(failure.reason, "screen_organization_mismatch");
      const stored = JSON.parse(dom.storage.get(SESSION_KEY)!) as { accessToken: string; refreshToken: string };
      assert.deepEqual([stored.accessToken, stored.refreshToken], ["tok-org-2-u-1", "ref-org-2"], "a sessão da organização 2 fica intacta");
    });

    await t.test(`a pessoa troca de organização entre o 401 e a repetição (${tenantId ? "com" : "sem"} organização nas opções)`, async () => {
      reset();
      storeSession("org-1");
      setScreenOrganization("org-1");
      let attempts = 0;
      routes = (call) => {
        if (call.path === "/auth/refresh") {
          // A organização da tela muda enquanto a renovação ainda está em voo.
          setScreenOrganization("org-2");
          return json(200, { data: { access_token: "tok-org-2-u-1", token_type: "Bearer", expires_in: 900, refresh_token: "ref-org-2" } });
        }
        if (call.path !== "/professional-statements") return undefined;
        attempts += 1;
        return attempts === 1 ? json(401, { error: { code: "INVALID_TOKEN" } }) : undefined;
      };
      const failure = await apiRequest("/professional-statements", { method: "POST", body: { description: TYPED }, tenantId }).then(() => null, (error: unknown) => error);
      const sent = calls.filter((call) => call.path === "/professional-statements").map((call) => [call.screen, call.token]);
      assert.deepEqual(sent, [["org-1", "tok-org-1-u-1"]], "a troca da organização da tela cancela a repetição");
      assert.deepEqual(saved, [], "o pedido da organização 1 não foi gravado na 2");
      assert.ok(failure instanceof ApiError);
      assert.equal(failure.reason, "screen_organization_mismatch");
      // Recarregar não resolve quando o navegador guardou a organização de uma com a sessão da outra: a saída é entrar de novo.
      assert.match(failure.safeMessage, /A sessão mudou\. Nada foi gravado\. Saia do sistema e entre de novo\./);
      assert.doesNotMatch(failure.safeMessage, /[Rr]ecarregue/);
    });
  }
});
