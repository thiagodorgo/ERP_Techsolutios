import assert from "node:assert/strict";
import { fixtureMenuResponse } from "./helpers/fixture-menu";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CONFIGURACOES-USUARIO (F4 e engrenagem) — "Minhas configurações" nos dois shells, com o servidor dublado.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
Object.assign(globalThis, {
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});

type Call = { method: string; path: string; body: Record<string, unknown> | null; screenOrganization: string | null };
let calls: Call[] = [];
let preferences: Record<string, unknown> = {};
let accountStatus = 200;

const reply = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const path = String(input).replace(/^.*\/api\/v1/, "");
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  calls.push({ method, path, body, screenOrganization: new Headers(init.headers).get("X-Screen-Organization") });
  const menu = fixtureMenuResponse(input, method);
  if (menu) return menu;
  if (path === "/me/account") {
    if (accountStatus !== 200) return reply(accountStatus, { error: { code: "X", message: "x" } });
    return reply(200, {
      data: {
        name: "Marina Exemplo",
        email: "marina@exemplo.invalid",
        nickname: (preferences.nickname as string) ?? null,
        roles: [],
        access: { organizationWide: false, yards: [{ id: "p1", name: "Pátio Norte" }, { id: "p2", name: "Pátio Centro" }] },
        hasPhoto: false,
      },
    });
  }
  if (path === "/me/preferences" && method === "PATCH") {
    // O servidor de hoje só guarda Grafite, Branca e Preta.
    if (body?.colorScheme === "azul") return reply(422, { error: { code: "UNPROCESSABLE_ENTITY", reason: "invalid_preference" } });
    for (const [key, value] of Object.entries(body ?? {})) {
      if (value === null) delete preferences[key];
      else preferences[key] = value;
    }
    return reply(200, { data: { ...preferences } });
  }
  if (path === "/me/preferences") return reply(200, { data: { ...preferences } });
  return reply(200, { data: [] });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { AppShell } = await import("../src/layouts/AppShell");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { AccountSettingsPage } = await import("../src/modules/account/pages/AccountSettingsPage");
const { cropPlacement } = await import("../src/modules/account/components/photo-crop");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 30)));
const rootColor = () => dom.doc.documentElement.getAttribute("data-tema");

function seed(saved: Record<string, unknown> = {}, storage: Record<string, string> = {}) {
  dom.storage.clear();
  calls = [];
  preferences = { ...saved };
  accountStatus = 200;
  dom.doc.documentElement.setAttribute("data-tema", "grafite");
  for (const [key, value] of Object.entries(storage)) window.localStorage.setItem(key, value);
  window.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização Exemplo", role: "manager", permissions: [] }),
  );
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "pessoa-1", name: "Marina Exemplo", roles: ["Super Admin"] } as typeof mockSession.user });
}

async function mount(path: string, scope: "tenant" | "platform" = "tenant") {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const layout = scope === "platform" ? PlatformLayout : AppShell;
  const tree = h(
    MemoryRouter,
    { initialEntries: [path] },
    h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(Routes, null, h(Route, { element: h(layout) }, h(Route, { path: "*", element: h(AccountSettingsPage, { scope }) }))),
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
const radio = (root: MiniDomElement, color: string) => elements(root, (el) => el.getAttribute("role") === "radio" && el.getAttribute("data-cor") === color)[0];
const gear = (root: MiniDomElement) => elements(root, (el) => el.localName === "a" && el.getAttribute("aria-label") === "Minhas configurações");
const sections = (root: MiniDomElement) =>
  elements(root, (el) => el.localName === "nav" && el.getAttribute("aria-label") === "Seções das configurações")
    .flatMap((nav) => elements(nav, (el) => el.localName === "button"))
    .map((el) => text(el).trim());
const click = async (el: MiniDomElement) => {
  await act(async () => el.click());
  await settle();
};
const patches = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);

test("B-CONFIG-USUARIO T-11: engrenagem nos dois shells, só as seções que funcionam, sem o menu antigo", async () => {
  for (const [scope, path] of [["tenant", "/minhas-configuracoes"], ["platform", "/platform/minhas-configuracoes"]] as const) {
    seed({ nickname: "Nina" });
    // A seção Notificações só existe para quem recebe avisos e enxerga algum dos assuntos.
    setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "pessoa-1", name: "Marina Exemplo", roles: ["Super Admin"], permissions: [...mockSession.user.permissions, "notifications:read", "fines:read"] } as typeof mockSession.user });
    const view = await mount(path, scope);
    try {
      assert.equal(gear(view.container).length, 1, `${scope}: uma engrenagem`);
      assert.equal(gear(view.container)[0].getAttribute("href"), path);
      assert.equal(gear(view.container)[0].getAttribute("aria-current"), "page");
      assert.deepEqual(
        sections(view.container),
        ["Meu perfil", "Aparência", "Segurança", "Preferências de trabalho", ...(scope === "tenant" ? ["Notificações"] : []), "Ajuda"],
      );
      assert.equal(elements(view.container, (el) => el.getAttribute("aria-label") === "Aparência das telas").length, 0, "o menu antigo saiu");
      const card = elements(view.container, (el) => (el.getAttribute("class") ?? "") === "ps-sb__info")[0];
      assert.match(text(card), /^Nina/, "o apelido aparece no cartão");
      assert.equal(elements(card, (el) => el.localName === "b")[0].getAttribute("title"), "Nina");
      assert.match(text(view.container), /Marina Exemplo/, "o nome verdadeiro continua no perfil");
      assert.equal(/Pátio Norte e Pátio Centro/.test(text(view.container)), scope === "tenant", "pátios só na organização");
    } finally {
      await view.unmount();
    }
  }
});

test("B-CONFIG-USUARIO T-10: trocar, cancelar e salvar o esquema, mandando só o que mudou", async () => {
  seed({ colorScheme: "grafite" });
  const view = await mount("/minhas-configuracoes");
  try {
    await click(button(view.container, "Aparência"));
    await click(radio(view.container, "preta"));
    assert.equal(rootColor(), "preta", "prévia na hora");
    await click(button(view.container, "Cancelar"));
    assert.equal(rootColor(), "grafite", "cancelar volta à cor guardada");
    assert.deepEqual(patches(), [], "cancelar não grava");

    await click(radio(view.container, "branca"));
    await click(button(view.container, "Salvar"));
    assert.deepEqual(patches(), [{ colorScheme: "branca" }]);
    assert.equal(rootColor(), "branca");
    assert.equal(button(view.container, "Salvar"), undefined, "nada pendente");

    // Azul-marinho: o servidor recusa; a cor fica no navegador e a antiga sai da conta.
    await click(radio(view.container, "azul"));
    await click(button(view.container, "Salvar"));
    assert.deepEqual(patches().slice(1), [{ colorScheme: "azul" }, { colorScheme: null }]);
    assert.equal(rootColor(), "azul");
    assert.match(text(view.container), /só neste navegador/);
  } finally {
    await view.unmount();
  }
});

test("B-CONFIG-USUARIO T-10c: sem cor guardada, a prévia continua pendente e cancelável", async () => {
  seed();
  const view = await mount("/minhas-configuracoes");
  try {
    await click(button(view.container, "Aparência"));
    await click(radio(view.container, "preta"));
    assert.ok(button(view.container, "Salvar"), "a prévia precisa poder ser salva");
    await click(button(view.container, "Cancelar"));
    assert.equal(rootColor(), "grafite");
    assert.deepEqual(patches(), []);
  } finally {
    await view.unmount();
  }
});

test("B-CONFIG-USUARIO T-10b: sair da tela com a prévia volta à cor guardada", async () => {
  seed({ colorScheme: "branca" });
  const view = await mount("/minhas-configuracoes");
  await click(button(view.container, "Aparência"));
  await click(radio(view.container, "preta"));
  await view.unmount();
  assert.equal(rootColor(), "branca");
});

test("B-CONFIG-USUARIO T-17: a cor da conta entra nos dois shells e a do aparelho não sobe", async () => {
  for (const scope of ["tenant", "platform"] as const) {
    seed({ colorScheme: "preta" });
    const view = await mount("/minhas-configuracoes", scope);
    try {
      assert.equal(rootColor(), "preta", scope);
    } finally {
      await view.unmount();
    }
  }
  seed({}, { "techsol.tema.dispositivo": "preta" });
  let view = await mount("/minhas-configuracoes");
  await view.unmount();
  assert.deepEqual(patches(), [], "a cor do aparelho não vira a de quem entrou");

  seed({}, { "techsol.tema.dispositivo": "preta", "techsol.tema.pessoa-1": "branca" });
  view = await mount("/minhas-configuracoes");
  await view.unmount();
  assert.deepEqual(patches(), [{ colorScheme: "branca" }], "a escolha pessoal antiga sobe uma vez");
});

test("CA-17: o console lê a própria conta antes de escolher organização", async () => {
  for (const context of ["ausente", "antiga"] as const) {
    seed({ colorScheme: "branca", nickname: "Nina" });
    if (context === "ausente") window.localStorage.removeItem("erp-techsolutions.active-context");
    const view = await mount("/platform/minhas-configuracoes", "platform");
    try {
      const accountCalls = calls.filter(({ path }) => path === "/me/account");
      assert.ok(accountCalls.length > 0, context);
      assert.ok(accountCalls.every(({ screenOrganization }) => screenOrganization === mockSession.tenant?.id), context);
      assert.equal(rootColor(), "branca");
      assert.match(text(view.container), /Marina Exemplo/);
    } finally {
      await view.unmount();
    }
  }
});

test("B-CONFIG-USUARIO: menu ao entrar recolhido vale ao entrar", async () => {
  seed({ sidebarStart: "collapsed" });
  const view = await mount("/minhas-configuracoes");
  try {
    assert.equal(elements(view.container, (el) => el.localName === "aside")[0].getAttribute("data-estado"), "recolhida");
  } finally {
    await view.unmount();
  }
});

test("B-CONFIG-USUARIO: sem permissão e erro têm estado próprio", async () => {
  for (const [status, expected] of [[403, /Acesso não permitido/], [500, /Não foi possível abrir suas configurações/]] as const) {
    seed();
    accountStatus = status;
    const view = await mount("/minhas-configuracoes");
    try {
      assert.match(text(view.container), expected);
      assert.deepEqual(sections(view.container), []);
    } finally {
      await view.unmount();
    }
  }
});

test("B-CONFIG-USUARIO: o recorte nunca deixa borda vazia", () => {
  const place = cropPlacement(1000, 500, 512, { zoom: 1, x: 5, y: 5 });
  assert.equal(place.height, 512);
  assert.equal(place.dy, 0);
  assert.equal(place.dx, 0, "empurrado até o limite, a borda esquerda da imagem encosta na do quadro");
});

test("CA-12: o console oferece a tela inicial pelas permissoes da plataforma", async () => {
  seed({ startPage: "/platform/health" });
  const view = await mount("/platform/minhas-configuracoes", "platform");
  try {
    const work = button(view.container, "Preferências de trabalho");
    assert.ok(work, "a preferencia de entrada precisa estar disponivel");
    await click(work);
    const options = elements(view.container, (el) => el.localName === "option");
    assert.ok(options.some((el) => el.getAttribute("value") === "/platform/health"));
    assert.ok(options.every((el) => (el.getAttribute("value") ?? "").startsWith("/platform/") || el.getAttribute("value") === ""));
    assert.doesNotMatch(text(view.container), /Itens por página/);
    const select = elements(view.container, (el) => el.localName === "select")[0];
    assert.ok(select);
    await act(async () => {
      const onChange = propsOf(select).onChange as (event: { target: { value: string } }) => void;
      onChange({ target: { value: "/platform/tenants" } });
    });
    await click(button(view.container, "Salvar"));
    assert.deepEqual(patches(), [{ startPage: "/platform/tenants" }]);
  } finally {
    await view.unmount();
  }
});

test("CA-12: a preferencia salva abre no console enquanto existir no menu efetivo", async () => {
  const { resolveStartRoute } = await import("../src/modules/account/start-page");
  seed({ startPage: "/platform/health" });
  const context = { tenantId: mockSession.tenant?.id };
  const user = { roles: ["Super Admin"], permissions: ["platform:tenants:read", "platform:health:read"] };
  assert.equal(await resolveStartRoute(context, user, "/platform/tenants", "platform"), "/platform/health");
  assert.equal(await resolveStartRoute(context, { ...user, permissions: ["platform:tenants:read"] }, "/platform/tenants", "platform"), "/platform/tenants");
});

test("CA-F6-AVISOS: configura somente assuntos autorizados e preserva os outros na gravação", async () => {
  seed({ mutedNotifications: ["insurance.renewal"] });
  const permissions = ["notifications:read", "fines:read"];
  setStoredAuthSession({ ...mockSession, user: {
    ...mockSession.user, id: "pessoa-1", name: "Pessoa Exemplo", roles: ["support"], permissions,
  } as typeof mockSession.user });
  const { container, unmount } = await mount("/minhas-configuracoes");
  try {
    const section = button(container, "Notificações");
    assert.ok(section, "a seção aparece para quem pode gerenciar ao menos um assunto");
    await click(section);
    const option = (label: string) => elements(container, (el) => el.localName === "label" && text(el).includes(label))
      .flatMap((labelEl) => elements(labelEl, (el) => el.localName === "input" && propsOf(el).type === "checkbox"))[0];

    const fine = option("Multa a vencer");
    assert.ok(fine);
    assert.equal(propsOf(fine).checked, true);
    assert.equal(option("Seguro a vencer"), undefined, "sem acesso ao assunto, não aparece");
    assert.equal(option("Segurança da conta"), undefined, "aviso obrigatório não tem controle");
    const change = propsOf(fine).onChange as (event: { currentTarget: { checked: boolean } }) => void;

    await act(() => change({ currentTarget: { checked: false } }));
    await click(button(container, "Salvar"));
    assert.deepEqual(patches(), [{ mutedNotifications: ["insurance.renewal", "fine.due"] }]);
    assert.equal(propsOf(option("Multa a vencer")!).checked, false);

    const enable = propsOf(option("Multa a vencer")!).onChange as typeof change;
    await act(() => enable({ currentTarget: { checked: true } }));
    await click(button(container, "Salvar"));
    assert.deepEqual(patches().at(-1), { mutedNotifications: ["insurance.renewal"] });
  } finally {
    await unmount();
  }
});
