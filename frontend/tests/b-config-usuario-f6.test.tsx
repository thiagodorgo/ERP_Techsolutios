import assert from "node:assert/strict";
import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SAVED_NOTICE } from "../src/modules/account/account.labels";
import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CONFIGURACOES-USUARIO (F6) — linhas compactas ou confortáveis, telefone e assinatura, com o servidor dublado.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
Object.assign(globalThis, {
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});

type Call = { method: string; path: string; body: Record<string, unknown> | null };
type Reply = { status: number; payload: unknown };
let calls: Call[] = [];
let preferences: Record<string, unknown> = {};
let phone: () => Promise<Reply> | Reply;
let signature: Reply;
let failColorSave: boolean;

globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const path = String(input).replace(/^.*\/api\/v1/, "");
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  calls.push({ method, path, body });
  const menu = fixtureMenuResponse(input, method);
  if (menu) return menu;
  const reply = ({ status, payload }: Reply) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  if (path === "/me/account") {
    return reply({
      status: 200,
      payload: { data: { name: "Marina Exemplo", email: "marina@exemplo.invalid", nickname: null, access: { organizationWide: true, yards: [] }, hasPhoto: false } },
    });
  }
  if (path === "/me/preferences") {
    if (failColorSave && method === "PATCH" && body?.colorScheme) throw new TypeError("Falha de rede simulada");
    for (const [key, value] of Object.entries(method === "PATCH" ? (body ?? {}) : {})) {
      if (value === null) delete preferences[key];
      else preferences[key] = value;
    }
    return reply({ status: 200, payload: { data: { ...preferences } } });
  }
  if (path === "/me/phone") return reply(await phone());
  if (path.startsWith("/attachments?")) return reply(signature);
  return reply({ status: 200, payload: { data: [] } });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { AppShell } = await import("../src/layouts/AppShell");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { AccountSettingsPage } = await import("../src/modules/account/pages/AccountSettingsPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 40)));
const signIn = (id: string, permissions: string[]) =>
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id, name: "Marina Exemplo", roles: ["Super Admin"], permissions } as typeof mockSession.user });

function seed(permissions: string[] = ["dashboard:read"], saved: Record<string, unknown> = {}) {
  dom.storage.clear();
  calls = [];
  preferences = { ...saved };
  failColorSave = false;
  phone = () => ({ status: 200, payload: { data: { phone: "(11) 95555-0101" } } });
  signature = { status: 200, payload: { registered: false } };
  window.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização Exemplo", role: "manager", permissions }),
  );
  signIn("pessoa-1", permissions);
}

async function mount(scope: "tenant" | "platform" = "tenant") {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const tree = h(
    MemoryRouter,
    { initialEntries: ["/minhas-configuracoes"] },
    h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(Routes, null, h(Route, { element: h(scope === "platform" ? PlatformLayout : AppShell) }, h(Route, { path: "*", element: h(AccountSettingsPage, { scope }) }))),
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

const button = (root: MiniDomElement, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const click = async (el: MiniDomElement) => {
  assert.ok(el, "o botão precisa existir");
  await act(async () => el.click());
  await settle();
};
const frame = (root: MiniDomElement) => elements(root, (el) => (el.getAttribute("class") ?? "").split(" ").includes("ps-palco"))[0];
const fact = (root: MiniDomElement, label: string) => {
  const term = elements(root, (el) => el.localName === "dt" && text(el) === label)[0];
  return term ? text(term.nextSibling as unknown as MiniDomElement) : null;
};
const patches = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);

test("T-F6-LINHAS: a escolha vai para a conta, muda a moldura na hora e volta ao padrão", async () => {
  for (const [scope, saved] of [["tenant", {}], ["platform", {}]] as const) {
    seed(["dashboard:read"], saved);
    const view = await mount(scope);
    try {
      assert.equal(frame(view.container).getAttribute("data-linhas"), null, "de fábrica: confortáveis");
      await click(button(view.container, "Aparência"));
      await click(button(view.container, "Compactas"));
      assert.equal(patches().length, 0, "só grava ao salvar");
      await click(button(view.container, "Salvar"));
      assert.deepEqual(patches(), [{ listDensity: "compact" }], "manda só o que mudou");
      assert.equal(frame(view.container).getAttribute("data-linhas"), "compact");
      await click(button(view.container, "Confortáveis"));
      await click(button(view.container, "Salvar"));
      assert.deepEqual(patches().at(-1), { listDensity: null }, "de fábrica volta como padrão");
      assert.equal(frame(view.container).getAttribute("data-linhas"), null);
    } finally {
      await view.unmount();
    }
  }
});

test("T-F6-LINHAS: texto, menu e linhas mudados juntos vão num pedido só", async () => {
  seed();
  const view = await mount();
  try {
    await click(button(view.container, "Aparência"));
    await click(button(view.container, "Compactas"));
    await click(button(view.container, "Maior"));
    await click(button(view.container, "Recolhido, só com os ícones"));
    await click(button(view.container, "Salvar"));
    assert.deepEqual(patches(), [{ textSize: "large", listDensity: "compact", sidebarStart: "collapsed" }]);
  } finally {
    await view.unmount();
  }
});

test("J1-F6-01-R · falha de rede no segundo PATCH não confirma todas as alterações", async () => {
  seed(["dashboard:read"], { colorScheme: "grafite" });
  failColorSave = true;
  const view = await mount();
  try {
    await click(button(view.container, "Aparência"));
    await click(button(view.container, "Maior"));
    await click(elements(view.container, (el) => el.localName === "button" && el.getAttribute("data-cor") === "azul")[0]);
    await click(button(view.container, "Salvar"));

    assert.deepEqual(patches(), [{ textSize: "large" }, { colorScheme: "azul" }]);
    assert.deepEqual(preferences, { textSize: "large", colorScheme: "grafite" });
    assert.match(text(view.container), /Não foi possível salvar/);
    assert.ok(!text(view.container).includes(SAVED_NOTICE));
  } finally {
    await view.unmount();
  }
});

test("J1-F6-01-R2 · Salvar grava texto e cor quando outra aba renova a sessão", async (t) => {
  seed(["dashboard:read"], { colorScheme: "grafite" });
  const view = await mount();
  const { authSessionStorageKey, getStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const session = getStoredAuthSession();
  assert.ok(session);
  const renewed = { ...session, accessToken: "other-tab-renewed", refreshToken: "other-tab-refresh" };
  const originalFetch = globalThis.fetch;
  const attempts: (string | null)[] = [];
  let localRefreshes = 0;
  t.mock.method(globalThis, "fetch", (resource: RequestInfo | URL, init?: RequestInit) => {
    const path = String(resource);
    if (path.endsWith("/auth/refresh")) {
      localRefreshes++;
      return Promise.resolve(new Response(null, { status: 401 }));
    }
    if (path.endsWith("/me/preferences") && init?.method === "PATCH") {
      const authorization = new Headers(init.headers).get("Authorization");
      attempts.push(authorization);
      if (attempts.length === 1) {
        // A outra aba escreve no armazenamento compartilhado sem passar pelo refresh deste módulo.
        window.localStorage.setItem(authSessionStorageKey, JSON.stringify(renewed));
      }
      if (authorization !== "Bearer other-tab-renewed") return Promise.resolve(new Response(null, { status: 401 }));
    }
    return originalFetch(resource, init);
  });

  try {
    await click(button(view.container, "Aparência"));
    await click(button(view.container, "Maior"));
    await click(elements(view.container, (el) => el.localName === "button" && el.getAttribute("data-cor") === "azul")[0]);
    await click(button(view.container, "Salvar"));

    assert.deepEqual(preferences, { textSize: "large", colorScheme: "azul" });
    assert.deepEqual(patches(), [{ textSize: "large" }, { colorScheme: "azul" }]);
    assert.deepEqual(attempts, [`Bearer ${session.accessToken}`, "Bearer other-tab-renewed", "Bearer other-tab-renewed"]);
    assert.equal(localRefreshes, 0);
    assert.ok(text(view.container).includes(SAVED_NOTICE));
  } finally {
    await view.unmount();
  }
});

test("T-F6-LINHAS: as três tabelas do sistema têm altura compacta", () => {
  const css = readFileSync(new URL("../src/styles/marca.css", import.meta.url), "utf8");
  for (const target of [".pat-ab-row td", ".pat-table__row", ".ui-table td"]) {
    assert.ok(css.includes(`.ps-palco[data-linhas="compact"] ${target}`), target);
  }
});

test("T-F6-TELEFONE: aparece para quem tem, some para quem não tem e a falha tem saída", async () => {
  seed();
  let view = await mount();
  assert.equal(fact(view.container, "Telefone"), "(11) 95555-0101");
  await view.unmount();

  seed();
  phone = () => ({ status: 200, payload: { data: {} } });
  view = await mount();
  assert.equal(fact(view.container, "Telefone"), null);
  await view.unmount();

  seed();
  phone = () => ({ status: 503, payload: { error: { code: "X", message: "mensagem crua" } } });
  view = await mount();
  try {
    assert.match(text(view.container), /Não foi possível carregar o seu telefone/);
    assert.doesNotMatch(text(view.container), /mensagem crua/);
    phone = () => ({ status: 200, payload: { data: { phone: "(11) 95555-0101" } } });
    await click(button(view.container, "Tentar de novo"));
    assert.equal(fact(view.container, "Telefone"), "(11) 95555-0101");
  } finally {
    await view.unmount();
  }

  seed();
  view = await mount("platform");
  assert.equal(calls.some((call) => call.path === "/me/phone"), false, "o console não lê dado de pátio");
  await view.unmount();
});

test("T-F6-TELEFONE: a resposta atrasada de quem saiu não aparece para quem entrou", async () => {
  seed();
  let release!: (reply: Reply) => void;
  let first = true;
  phone = () => {
    if (!first) return { status: 200, payload: { data: { phone: "(11) 95555-0202" } } };
    first = false;
    return new Promise<Reply>((resolve) => { release = resolve; });
  };
  const view = await mount();
  try {
    await act(async () => signIn("pessoa-2", ["dashboard:read"]));
    await settle();
    await act(async () => release({ status: 200, payload: { data: { phone: "(11) 95555-0101" } } }));
    await settle();
    assert.equal(fact(view.container, "Telefone"), "(11) 95555-0202");
  } finally {
    await view.unmount();
  }
});

test("T-F6-ASSINATURA: só a situação, só para quem emite termo, e só da própria pessoa", async () => {
  seed(["release:process"]);
  signature = { status: 200, payload: { registered: true, fileName: "rubrica-da-marina.png" } };
  let view = await mount();
  assert.equal(fact(view.container, "Assinatura para documentos"), "Cadastrada");
  assert.doesNotMatch(text(view.container), /rubrica-da-marina/, "nada do arquivo aparece");
  assert.deepEqual(calls.filter((call) => call.path.startsWith("/attachments")).map((call) => call.path), ["/attachments?entityType=user_term_identity&entityId=pessoa-1&view=signature-status"]);
  await view.unmount();

  seed(["release:process"]);
  signature = { status: 200, payload: { registered: false } };
  view = await mount();
  assert.match(fact(view.container, "Assinatura para documentos") ?? "", /Falta cadastrar/, "o estado falso indica que falta assinatura");
  await view.unmount();

  seed(["release:process"]);
  signature = { status: 503, payload: { error: { code: "X", message: "x" } } };
  view = await mount();
  assert.equal(fact(view.container, "Assinatura para documentos"), null, "falha nunca vira falta cadastrar");
  assert.match(text(view.container), /Não foi possível carregar a situação da sua assinatura/);
  await view.unmount();

  seed(["dashboard:read"]);
  view = await mount();
  assert.equal(fact(view.container, "Assinatura para documentos"), null);
  assert.equal(calls.some((call) => call.path.startsWith("/attachments")), false, "sem a permissão, nem pergunta ao servidor");
  await view.unmount();
});
