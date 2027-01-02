import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — o shell da organização (`AppShell`) montado de verdade, com a `Sidebar` da biblioteca.
// A regra do menu não muda: o shell continua calculando o menu (`buildSidebarNav`) e as leituras dos contadores; a
// sidebar só desenha. Sem a barra de cima, a busca e o sino ficam na sidebar (sb-04).
//   T-S2  a apresentação não muda a regra: para cada um dos 6 perfis de menu, os grupos e as rotas desenhados no nav são
//         os que `buildSidebarNav` devolve, na mesma ordem;
//   T-S3  um e só um item com `aria-current="page"` para a rota atual, também em /operations/map (o mapa sem título
//         visível, D-DONO-2811-MAPA-SEM-TITULO: o item amarelo diz onde a pessoa está) e em /approvals;
//   T-S5  "Sair": um único botão com esse nome; o clique limpa a organização, sai e vai para /login, nessa ordem;
//   T-S6  as guardas do shell: sem sessão vai para /login; sem organização vai para /select-context;
//   T-S8  sem ficção: o nome vem da sessão (sem nome, o perfil); o cabeçalho mostra só a marca Pátio Sul;
//   T-S10 o menu de aparência continua no shell, sem escopo de plataforma, no alto, na linha da busca (no cartão de quem
//         entrou ficou só a engrenagem, D-DONO-2212-CONFIGURACOES-DO-USUARIO);
//   T-S11 a busca abre a paleta de comandos;
//   T-S12 o sino só aparece com `notifications:read` e leva a /notifications.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
// A paleta de comandos põe o foco no campo no quadro seguinte; o DOM mínimo não tem `requestAnimationFrame`.
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });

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
const { AppShell } = await import("../src/layouts/AppShell");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { EventProvider, useEvents } = await import("../src/providers/EventProvider");
const { eventBus } = await import("../src/services/realtime/eventBus");
const { setStoredAuthSession, authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const nav = await import("../src/layouts/appSidebarNav");
const { openableNav } = await import("../src/components/command-palette/logic");
const { adaptBackendNavigationMenu } = await import("../src/modules/navigation/navigation.adapter");
const { fixtureNavigationMenu: getMockNavigationMenu } = await import("./helpers/fixture-menu");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};

const CONTEXT_KEY = "erp-techsolutions.active-context";
const BASE_PERMISSIONS = ["dashboard:view", "work_orders:read"];

type Seed = { roles: string[]; permissions?: string[]; name?: string | null; withContext?: boolean; withSession?: boolean };

function seed({ roles, permissions = BASE_PERMISSIONS, name = "Usuário Exemplo", withContext = true, withSession = true }: Seed) {
  dom.storage.clear();
  if (withSession) {
    const user = { ...mockSession.user, roles, permissions: [...permissions] } as Record<string, unknown>;
    if (name === null) delete user.name;
    else user.name = name;
    setStoredAuthSession({ ...mockSession, tenant: { id: "org-exemplo", name: "Organização Exemplo" }, user: user as typeof mockSession.user });
  }
  if (withContext) {
    dom.storage.set(
      CONTEXT_KEY,
      JSON.stringify({ tenantId: "org-exemplo", tenantName: "Organização Exemplo", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: roles[0], permissions, enabledModules: [], scope: "tenant" }),
    );
  }
}

let lastPath = "";
function PathProbe() {
  const location = useLocation();
  lastPath = `${location.pathname}${location.search}`;
  return null;
}

function tree(path: string) {
  return h(
    MemoryRouter,
    { initialEntries: [path] },
    h(
      AuthProvider,
      null,
      h(
        TenantProvider,
        null,
        h(
          PermissionProvider,
          null,
          h(PathProbe),
          h(
            Routes,
            null,
            h(Route, { path: "/login", element: h("p", { "data-rota": "login" }, "tela de login") }),
            h(Route, { path: "/select-context", element: h("p", { "data-rota": "select-context" }, "escolha da organização") }),
            h(Route, { element: h(AppShell) }, h(Route, { path: "*", element: h("p", { "data-rota": "conteudo" }, "conteúdo") })),
          ),
        ),
      ),
    ),
  );
}

async function mount(path: string) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(tree(path) as never);
  });
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const byTag = (root: MiniDomElement, tag: string) => elements(root, (el) => el.localName === tag);
const named = (el: MiniDomElement) => el.getAttribute("aria-label") ?? text(el).trim();
const navOf = (root: MiniDomElement) => {
  const navs = byTag(root, "nav");
  assert.equal(navs.length, 1, "um único nav no shell");
  return navs[0];
};
const groupsOf = (navEl: MiniDomElement) =>
  elements(navEl, (el) => el.getAttribute("role") === "group").map((group) => {
    const labelId = group.getAttribute("aria-labelledby");
    const label = elements(group, (el) => el.getAttribute("id") === labelId)[0];
    return { label: label ? text(label).trim() : "", paths: byTag(group, "a").map((a) => a.getAttribute("href") ?? "") };
  });

const MENU_PROFILES: ReadonlyArray<readonly [string, string[]]> = [
  ["admin", ["Administrador"]],
  ["gestor", ["Gestor Operacional"]],
  ["dispatcher", ["Operador Logistico"]],
  ["finance", ["Financeiro"]],
  ["inventory", ["Estoque"]],
  ["support", ["Supervisor"]],
];

test("T-S2 para cada um dos 6 perfis, o nav desenha os grupos e as rotas de buildSidebarNav, na mesma ordem", async (t) => {
  const response = getMockNavigationMenu(undefined);
  t.mock.method(globalThis, "fetch", async (input: unknown) =>
    Response.json(String(input).endsWith("/navigation/menu") ? response : { data: [] }));
  const menu = {
    items: adaptBackendNavigationMenu(response),
    governedPaths: response.metadata?.governedPaths ?? [],
    enabledModules: response.metadata?.enabledModules ?? [],
    hasMetadata: true,
  };
  // Com as rotas que negam fora do menu, cada perfil precisa de ao menos uma chave de um item dele.
  const permissions = [...BASE_PERMISSIONS, "notifications:read"];
  const backendRoles = mockSession.user.backendRoles;
  const hidden = nav.computeHiddenNavPaths(menu.items, menu.governedPaths, permissions, backendRoles);
  for (const [kind, roles] of MENU_PROFILES) {
    assert.equal(nav.roleKindFor(roles), kind);
    seed({ roles, permissions });
    const view = await mount("/dashboard");
    try {
      // Quem não abre a rota não vê o item: o menu é o de buildSidebarNav depois da mesma decisão da busca.
      const session = { permissions: permissions, backendRoles, menu };
      const expected = openableNav(nav.buildSidebarNav(roles, hidden, null, Object.keys(nav.MODULE_NAV), session), (key) => permissions.includes(key), session).map((group) => ({ label: group.label, paths: group.items.map((item) => item.path) }));
      assert.ok(expected.length > 0, `${kind}: o menu tem grupos`);
      assert.deepEqual(groupsOf(navOf(view.container)), expected, `${kind}: o nav é o buildSidebarNav`);
    } finally {
      await view.unmount();
    }
  }
});

test("T-S3 um e só um item com aria-current='page', também no mapa (sem título visível) e em Aprovações", async (t) => {
  // A aba Cobranças só entra no menu com a chave de tela que o servidor devolve junto com o menu.
  t.mock.method(globalThis, "fetch", async (input: unknown) =>
    Response.json(String(input).endsWith("/navigation/menu")
      ? { ...getMockNavigationMenu(), metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: ["screen:finance.receivables"] } }
      : { data: [] }));
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["/dashboard", "Dashboard"],
    ["/operations/map", "Mapa Operacional"],
    ["/approvals", "Aprovações"],
    ["/finance/cheques", "Cheques"],
    ["/finance?aba=rec", "Cobranças"],
    ["/work-orders/123", "Ordens de Serviço"],
  ];
  for (const [path, label] of cases) {
    seed({ roles: ["Administrador"], permissions: ["dashboard:view", "work_orders:read", "field_location:read", "cheques:read", "financial_receivables:read", "screen:finance.receivables"] });
    const view = await mount(path);
    try {
      const current = elements(navOf(view.container), (el) => el.getAttribute("aria-current") === "page");
      assert.equal(current.length, 1, `${path}: um e só um item ativo (achados: ${current.map(named).join(", ")})`);
      assert.equal(current[0].localName, "a");
      assert.equal(named(current[0]), label, `${path}: o item ativo é ${label}`);
      assert.equal(elements(view.container, (el) => el.getAttribute("aria-current") === "page").length, 1, `${path}: nada fora do nav marcado`);
    } finally {
      await view.unmount();
    }
  }
});

test("T-S5 'Sair' é um único botão; o clique limpa a organização, sai e vai para /login, nessa ordem", async () => {
  seed({ roles: ["Administrador"] });
  const events: string[] = [];
  const storage = (globalThis as unknown as { window: { localStorage: { removeItem: (key: string) => void } } }).window.localStorage;
  const originalRemove = storage.removeItem;
  storage.removeItem = (key: string) => {
    events.push(`remove:${key}`);
    originalRemove(key);
  };
  const view = await mount("/dashboard");
  try {
    const sair = elements(view.container, (el) => el.localName === "button" && named(el) === "Sair");
    assert.equal(sair.length, 1, "um único botão Sair");
    assert.equal(elements(view.container, (el) => (el.localName === "button" || el.localName === "a") && named(el) === "Sair").length, 1, "nenhum outro controle chamado Sair");
    assert.equal(elements(navOf(view.container), (el) => named(el) === "Sair").length, 0, "o Sair fica fora do nav");
    events.length = 0;
    await act(async () => {
      sair[0].click();
    });
    events.push(`rota:${lastPath}`);
    const tenant = events.indexOf(`remove:${CONTEXT_KEY}`);
    const session = events.indexOf(`remove:${authSessionStorageKey}`);
    assert.ok(tenant >= 0, `limpa a organização (${events.join(" → ")})`);
    assert.ok(session > tenant, `sai depois de limpar a organização (${events.join(" → ")})`);
    assert.equal(lastPath, "/login", "vai para /login");
    assert.equal(dom.storage.get(authSessionStorageKey), undefined, "a sessão saiu");
    assert.equal(elements(view.container, (el) => el.getAttribute("data-rota") === "login").length, 1, "a tela de login aparece");
  } finally {
    storage.removeItem = originalRemove;
    await view.unmount();
  }
});

test("T-S6 as guardas do shell: sem sessão vai para /login; sem organização vai para /select-context", async () => {
  seed({ roles: ["Administrador"], withSession: false, withContext: false });
  let view = await mount("/dashboard");
  try {
    assert.equal(lastPath, "/login", "sem sessão vai para /login");
    assert.equal(byTag(view.container, "nav").length, 0, "nada do shell aparece");
  } finally {
    await view.unmount();
  }
  seed({ roles: ["Administrador"], withContext: false });
  view = await mount("/dashboard");
  try {
    assert.equal(lastPath, "/select-context", "sem organização vai para /select-context");
    assert.equal(byTag(view.container, "nav").length, 0);
  } finally {
    await view.unmount();
  }
});

test("T-S8 sem ficção: o nome vem da sessão (sem nome, o perfil), e o cabeçalho mostra a caminhonete e a organização", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown) =>
    Response.json(String(input).endsWith("/me") ? { data: { tenant: { id: "org-exemplo" }, onlyYard: null } } : { data: [] }));
  seed({ roles: ["Administrador"], name: "Alice Prado" });
  let view = await mount("/dashboard");
  try {
    const all = text(view.container);
    assert.match(all, /Alice Prado/, "o nome vem da sessão");
    assert.match(all, /Administrador/, "o perfil aparece");
    // D-DONO-0101-SIDEBAR-NOME-DO-PATIO: saiu o logo completo; o cabeçalho diz a organização ativa, sem marca fixa.
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    assert.ok(!byTag(view.container, "img").some((el) => el.getAttribute("alt") === "Pátio Sul Brasil"), "sem o logo completo");
    assert.doesNotMatch(text(view.container), /Pátio Sul/, "nenhum nome fixo de marca");
    assert.match(text(view.container), /Organização Exemplo/, "o nome da organização ativa aparece no cabeçalho");
    for (const fiction of ["TechSolutions", "PLATAFORMA ERP", "Rafael Souza"]) assert.doesNotMatch(all, new RegExp(fiction), `${fiction} não aparece`);
  } finally {
    await view.unmount();
  }
  seed({ roles: ["Administrador"], name: null });
  view = await mount("/dashboard");
  try {
    const all = text(view.container);
    assert.doesNotMatch(all, /Rafael Souza|TechSolutions|PLATAFORMA ERP/, "sem nome, nada de nome de reserva");
    const info = elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ps-sb__info"))[0];
    assert.ok(info, "o bloco de quem entrou existe");
    assert.match(text(info), /^Administrador/, "sem nome na sessão, mostra o perfil");
    const avatar = elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ps-sb__avatar"))[0];
    assert.notEqual(text(avatar).trim(), "RS", "as iniciais não são as do nome de reserva");
  } finally {
    await view.unmount();
  }
});

test("T-S10 o menu antigo de aparência saiu do shell (B-CONFIGURACOES-USUARIO F5)", async () => {
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const triggers = elements(view.container, (el) => el.getAttribute("aria-label") === "Aparência das telas");
    assert.equal(triggers.length, 0, "nenhum gatilho de aparência");
  } finally {
    await view.unmount();
  }
});

test("T-S11 a busca, na sidebar, abre a paleta de comandos", async () => {
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const search = elements(view.container, (el) => el.localName === "button" && el.getAttribute("aria-keyshortcuts") === "Control+K");
    assert.equal(search.length, 1, "um botão de busca");
    assert.match(text(search[0]), /Buscar ou ir para…/);
    assert.equal(search[0].closest("nav"), null, "a busca fica fora do nav");
    assert.equal(elements(view.container, (el) => el.getAttribute("role") === "search").length, 0, "fechada no início");
    await act(async () => {
      search[0].click();
    });
    const panel = elements(view.container, (el) => el.getAttribute("role") === "search");
    assert.equal(panel.length, 1, "a paleta abre");
    assert.equal(panel[0].getAttribute("aria-label"), "Ir para");
    assert.ok(panel[0].parentNode === search[0].parentNode, "ancorada no próprio campo da barra");
    assert.equal(elements(view.container, (el) => el.getAttribute("role") === "dialog" || (el.getAttribute("class") ?? "").includes("ui-overlay")).length, 0, "sem véu e sem janela no meio");
  } finally {
    await view.unmount();
  }
});

test("T-S11b o menu que chega com a busca aberta não apaga o digitado; a troca de organização apaga", async (t) => {
  seed({ roles: ["Administrador"] });
  const completeMenus: Array<() => void> = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!url.endsWith("/navigation/menu")) return Response.json({ data: [] });
    return new Promise<Response>((resolve) => { completeMenus.push(() => resolve(Response.json(getMockNavigationMenu()))); });
  });
  const view = await mount("/dashboard");
  t.after(view.unmount);
  const field = () => elements(view.container, (el) => el.getAttribute("role") === "combobox")[0];
  const options = () => elements(view.container, (el) => el.getAttribute("role") === "option");

  await act(async () => elements(view.container, (el) => el.getAttribute("aria-keyshortcuts") === "Control+K")[0].click());
  await act(async () => (propsOf(field()).onChange as (event: unknown) => void)({ target: { value: "ordens" } }));
  assert.ok(completeMenus.length > 0, "o menu ainda está carregando");
  assert.equal(options().length, 0, "sem menu, nenhum destino");

  await act(async () => completeMenus.splice(0).forEach((complete) => complete()));
  assert.equal(propsOf(field()).value, "ordens", "o digitado fica");
  assert.ok(options().some((option) => text(option).includes("Ordens de Serviço")), "o menu novo entra no resultado");

  await act(async () => {
    const next = JSON.stringify({ ...JSON.parse(dom.storage.get(CONTEXT_KEY)!), tenantId: "org-destino" });
    dom.storage.set(CONTEXT_KEY, next);
    dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: CONTEXT_KEY, newValue: next }));
  });
  assert.equal(propsOf(field()).value, "", "outra organização começa com a busca limpa");
});

test("T-S12 o sino só aparece com notifications:read e leva a /notifications", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown) =>
    Response.json(String(input).endsWith("/navigation/menu") ? getMockNavigationMenu() : { data: [] }));
  const bells = (root: MiniDomElement) =>
    elements(root, (el) => el.localName === "a" && el.getAttribute("href") === "/notifications" && el.closest("nav") === null);
  seed({ roles: ["Administrador"], permissions: [...BASE_PERMISSIONS, "notifications:read"] });
  let view = await mount("/dashboard");
  try {
    const found = bells(view.container);
    assert.equal(found.length, 1, "com notifications:read, o sino aparece fora do nav");
    assert.equal(found[0].getAttribute("title"), "Notificações");
    assert.match(named(found[0]), /^Abrir notificações/, "o sino tem nome próprio, diferente do item do menu");
  } finally {
    await view.unmount();
  }
  seed({ roles: ["Administrador"], permissions: BASE_PERMISSIONS });
  view = await mount("/dashboard");
  try {
    assert.equal(bells(view.container).length, 0, "sem notifications:read, sem sino");
  } finally {
    await view.unmount();
  }
});


async function checkCountersAfterContextChange(change: () => void) {
  seed({ roles: ["Administrador"], permissions: [...BASE_PERMISSIONS, "notifications:read"] });
  const originalFetch = globalThis.fetch;
  const pending: Array<{ endpoint: string; resolve: (response: Response) => void }> = [];
  globalThis.fetch = (input) => {
    const endpoint = new URL(String(input), "http://example.test").pathname;
    if (endpoint.endsWith("/navigation/menu")) return Promise.resolve(Response.json(getMockNavigationMenu()));
    if (!endpoint.endsWith("/notifications/unread-count") && !endpoint.endsWith("/approvals/pending")) {
      return Promise.resolve(Response.json({ data: [] }));
    }
    return new Promise<Response>((resolve) => pending.push({ endpoint, resolve }));
  };
  const answer = async (count: number) => {
    // A carga do menu efetivo refaz os contadores: vale o último par; o anterior responde depois e tem de ser descartado.
    const superseded = pending.splice(0, Math.max(0, pending.length - 2));
    const requests = pending.splice(0);
    assert.equal(requests.length, 2);
    assert.equal(new Set(requests.map(({ endpoint }) => endpoint)).size, 2);
    await act(async () => {
      for (const { endpoint, resolve } of requests) {
        const data = endpoint.endsWith("/unread-count") ? { count } : Array.from({ length: count }, (_, index) => ({
          id: String(index), entity_type: "work_order", entity_id: "os-1", status: "pending_approval",
          requested_by: "pessoa", requested_at: "2026-12-29T00:00:00Z", pending_reason: "Conferir",
          safe_message: "Aprovação pendente",
        }));
        resolve(Response.json({ data }));
      }
    });
    await act(async () => {
      for (const { endpoint, resolve } of superseded) {
        resolve(Response.json({ data: endpoint.endsWith("/unread-count") ? { count: 9 } : [] }));
      }
    });
  };
  const view = await mount("/dashboard");
  const labels = () => elements(view.container, (el) => el.localName === "a").map(named).join("|");
  try {
    await answer(4);
    assert.match(labels(), /Abrir notificações, 4 não lidas/);
    assert.match(labels(), /Aprovações, 4 pendentes/);
    await act(async () => {
      dom.win.dispatchEvent(new Event("notifications:changed"));
      dom.win.dispatchEvent(new Event("approvals:changed"));
    });
    const stale = pending.splice(0);
    assert.equal(stale.length, 2);
    await act(async () => change());
    assert.doesNotMatch(labels(), /4 (não lidas|pendentes)/);
    await answer(1);
    await act(async () => {
      for (const { endpoint, resolve } of stale) {
        resolve(Response.json({ data: endpoint.endsWith("/unread-count") ? { count: 9 } : [] }));
      }
    });
    assert.match(labels(), /Abrir notificações, 1 não lida/);
    assert.match(labels(), /Aprovações, 1 pendente/);
  } finally {
    await view.unmount();
    globalThis.fetch = originalFetch;
  }
}

test("M10-05 troca de pessoa limpa os contadores do shell e descarta respostas anteriores", () =>
  checkCountersAfterContextChange(() => {
    const previousSession = JSON.parse(dom.storage.get(authSessionStorageKey)! as string) as typeof mockSession;
    setStoredAuthSession({ ...previousSession, accessToken: "sessao-de-teste-b", user: { ...previousSession.user, id: "pessoa-b" } });
  }));

test("T-11 troca de organização limpa os contadores do shell e descarta respostas anteriores", () =>
  checkCountersAfterContextChange(() => {
    const session = JSON.parse(dom.storage.get(authSessionStorageKey)! as string) as typeof mockSession;
    setStoredAuthSession({ ...session, tenant: { id: "org-destino", name: "B" }, accessToken: "sessao-de-teste-b" });
    const previous = JSON.parse(dom.storage.get(CONTEXT_KEY)!);
    const next = JSON.stringify({ ...previous, tenantId: "org-destino" });
    dom.storage.set(CONTEXT_KEY, next);
    dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: CONTEXT_KEY, newValue: next }));
  }));

test("T-11 troca de organização: Cheques some no carregamento e permanece oculto no menu novo", async (t) => {
  const path = "/finance/cheques";
  const menuItem = { id: "finance.cheques", label: "Cheques", path, group: "finance", icon: "Wallet", order: 1, status: "implemented" };
  const dashboard = { ...menuItem, id: "dashboard", label: "Dashboard", path: "/dashboard", group: "main" };
  const menuResponse = (hasCheques: boolean) => Response.json({
    data: hasCheques ? [dashboard, menuItem] : [dashboard],
    metadata: { governedPaths: [path], ...individualGrantFixtureMetadata() },
  });
  seed({ roles: ["Financeiro"], permissions: ["dashboard:view", "work_orders:read", "field_location:read", "cheques:read", "financial_receivables:read", "screen:finance.receivables"] });
  const session = JSON.parse(dom.storage.get(authSessionStorageKey)! as string) as typeof mockSession;

  const requests: string[] = [];
  // Shell e permissões perguntam o menu, cada um: a resposta atrasada vale para os dois.
  const completeMenus: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    if (!url.endsWith("/navigation/menu")) return Response.json({ data: [] });
    const organization = new Headers(init.headers).get("X-Screen-Organization") ?? "";
    requests.push(organization);
    if (organization === "org-exemplo") return menuResponse(true);
    return new Promise<Response>((resolve) => { completeMenus.push(resolve); });
  });

  const view = await mount("/dashboard");
  t.after(view.unmount);
  const links = () => byTag(navOf(view.container), "a").map((link) => link.getAttribute("href"));
  assert.ok(links().includes(path), "A: Cheques visível");

  await act(async () => {
    const permissions = ["dashboard:view"];
    setStoredAuthSession({
      ...session, tenant: { id: "org-destino", name: "B" }, accessToken: "sessao-de-teste-b",
      user: { ...session.user, permissions },
    });
    const previous = JSON.parse(dom.storage.get(CONTEXT_KEY)!);
    const next = JSON.stringify({ ...previous, tenantId: "org-destino", permissions });
    dom.storage.set(CONTEXT_KEY, next);
    dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: CONTEXT_KEY, newValue: next }));
  });
  assert.deepEqual(requests.filter((item, index) => item !== requests[index - 1]), ["org-exemplo", "org-destino"]);
  assert.ok(!links().includes(path), "B carregando: Cheques oculto");

  await act(async () => completeMenus.forEach((resolve) => resolve(menuResponse(false))));
  assert.ok(links().includes("/dashboard"), "B pronta: menu carregado");
  assert.ok(!links().includes(path), "B pronta: Cheques oculto");
});

test("M10-05 troca de pessoa limpa o histórico do provedor sem remontar os filhos", async () => {
  seed({ roles: ["Administrador"] });
  const previousSession = JSON.parse(dom.storage.get(authSessionStorageKey)! as string) as typeof mockSession;
  let mounts = 0;
  function EventsProbe() {
    const { events } = useEvents();
    React.useEffect(() => { mounts += 1; }, []);
    return h("p", null, events.map(({ id }) => id).join(","));
  }
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const publish = (id: string) => eventBus.publish({
    id, name: "WorkOrderUpdated", aggregateId: "os", aggregateType: "work-order",
    tenantId: "org-exemplo", branchId: "fil-1", occurredAt: "2026-12-29T00:00:00Z",
    state: "reconciled", payload: {},
  });
  try {
    await act(async () => {
      root.render(h(AuthProvider, null, h(TenantProvider, null, h(EventProvider, null, h(EventsProbe)))));
    });
    await act(async () => { publish("evento-a"); });
    assert.match(text(container), /evento-a/);
    await act(async () => {
      setStoredAuthSession({ ...previousSession, accessToken: "sessao-de-teste-b", user: { ...previousSession.user, id: "pessoa-b" } });
    });
    assert.equal(text(container), "");
    await act(async () => { publish("evento-b"); });
    assert.equal(text(container), "evento-b");
    assert.equal(mounts, 1);
  } finally {
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
  }
});
