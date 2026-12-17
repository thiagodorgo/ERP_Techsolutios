import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — o shell da organização (`AppShell`) montado de verdade, com a `Sidebar` da biblioteca.
// A regra do menu não muda: o shell continua calculando o menu (`buildSidebarNav`) e as leituras dos contadores; a
// sidebar só desenha. Sem a barra de cima, a busca e o sino ficam na sidebar (sb-04).
//   T-S2  a apresentação não muda a regra: para cada um dos 6 perfis de menu, os grupos e as rotas desenhados no nav são
//         os que `buildSidebarNav` devolve, na mesma ordem;
//   T-S3  um e só um item com `aria-current="page"` para a rota atual, também em /operations/map (o mapa sem título
//         visível, D-DONO-2811-MAPA-SEM-TITULO: o item amarelo diz onde a pessoa está) e em /approvals;
//   T-S5  "Sair": um único botão com esse nome; o clique limpa a organização, sai e vai para /login, nessa ordem;
//   T-S6  as guardas do shell: sem sessão vai para /login; sem organização vai para /select-context;
//   T-S8  sem ficção: o nome vem da sessão (sem nome, o perfil); "TechSolutions", "PLATAFORMA ERP" e "Rafael Souza" somem;
//   T-S10 o menu de aparência continua no shell, sem escopo de plataforma, agora no bloco de quem entrou, no alto;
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
const { setStoredAuthSession, authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const nav = await import("../src/layouts/appSidebarNav");
const { adaptBackendNavigationMenu } = await import("../src/modules/navigation/navigation.adapter");
const { getMockNavigationMenu } = await import("../src/modules/navigation/navigation.mock");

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
    setStoredAuthSession({ ...mockSession, user: user as typeof mockSession.user });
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

function tree(path: string, content = "conteúdo") {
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
            h(Route, { element: h(AppShell) }, h(Route, { path: "*", element: h("p", { "data-rota": "conteudo" }, content) })),
          ),
        ),
      ),
    ),
  );
}

async function mount(path: string, content?: string) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(tree(path, content) as never);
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

test("T-S2 para cada um dos 6 perfis, o nav desenha os grupos e as rotas de buildSidebarNav, na mesma ordem", async () => {
  const hidden = nav.computeHiddenNavPaths(adaptBackendNavigationMenu(getMockNavigationMenu(undefined)), []);
  for (const [kind, roles] of MENU_PROFILES) {
    assert.equal(nav.roleKindFor(roles), kind);
    seed({ roles });
    const view = await mount("/dashboard");
    try {
      const expected = nav.buildSidebarNav(roles, hidden, null).map((group) => ({ label: group.label, paths: group.items.map((item) => item.path) }));
      assert.ok(expected.length > 0, `${kind}: o menu tem grupos`);
      assert.deepEqual(groupsOf(navOf(view.container)), expected, `${kind}: o nav é o buildSidebarNav`);
    } finally {
      await view.unmount();
    }
  }
});

test("T-S3 um e só um item com aria-current='page', também no mapa (sem título visível) e em Aprovações", async () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["/dashboard", "Dashboard"],
    ["/operations/map", "Mapa Operacional"],
    ["/approvals", "Aprovações"],
    ["/finance/cheques", "Cheques"],
    ["/finance?aba=rec", "Cobranças"],
    ["/work-orders/123", "Ordens de Serviço"],
  ];
  for (const [path, label] of cases) {
    seed({ roles: ["Administrador"], permissions: ["dashboard:view"] });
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

test("T-S8 sem ficção: o nome vem da sessão (sem nome, o perfil), sem TechSolutions, PLATAFORMA ERP nem Rafael Souza", async () => {
  seed({ roles: ["Administrador"], name: "Alice Prado" });
  let view = await mount("/dashboard");
  try {
    const all = text(view.container);
    assert.match(all, /Alice Prado/, "o nome vem da sessão");
    assert.match(all, /Administrador/, "o perfil aparece");
    assert.match(all, /Pátio Sul/, "a marca");
    assert.match(all, /Organização Exemplo/, "a organização ativa na linha pequena");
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

test("T-S10 o menu de aparência continua no shell, sem escopo de plataforma, no bloco de quem entrou, no alto", async () => {
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const triggers = elements(view.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Aparência das telas");
    assert.equal(triggers.length, 1, "um gatilho de aparência");
    const user = triggers[0].closest("div");
    assert.ok(user && (user.getAttribute("class") ?? "").includes("ps-sb__usuario"), "o gatilho fica no bloco de quem entrou");
    // No alto: o gatilho vem antes do nav na ordem do documento.
    const order = elements(view.container, (el) => el === triggers[0] || el.localName === "nav").map((el) => el.localName);
    assert.deepEqual(order, ["button", "nav"], "o gatilho fica acima do menu");
    await act(async () => {
      triggers[0].click();
    });
    const panel = elements(view.container, (el) => el.getAttribute("role") === "menu" && el.getAttribute("aria-label") === "Aparência das telas");
    assert.equal(panel.length, 1, "o painel abre");
    assert.doesNotMatch(text(panel[0]), /Custo da nuvem/, "sem as telas da plataforma");
    assert.ok(elements(panel[0], (el) => el.getAttribute("role") === "menuitemradio").length >= 3, "as opções das telas da organização");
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
    assert.equal(elements(view.container, (el) => el.getAttribute("role") === "dialog").length, 0, "fechada no início");
    await act(async () => {
      search[0].click();
    });
    const dialog = elements(view.container, (el) => el.getAttribute("role") === "dialog");
    assert.equal(dialog.length, 1, "a paleta abre");
    assert.equal(dialog[0].getAttribute("aria-label"), "Ir para");
  } finally {
    await view.unmount();
  }
});

test("T-S12 o sino só aparece com notifications:read e leva a /notifications", async () => {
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

test("T-1/T-2 celular inicia com gaveta inerte e gatilho abre um único menu", async () => {
  const originalMatchMedia = dom.win.matchMedia;
  dom.win.matchMedia = () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as MediaQueryList;
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const drawer = elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ps-drawer"))[0];
    const trigger = elements(view.container, (el) => el.getAttribute("aria-label") === "Abrir menu")[0];
    assert.equal(drawer.getAttribute("inert"), "", "a gaveta fechada não aceita foco");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(trigger.getAttribute("aria-controls"), "ps-sb");
    assert.equal(byTag(view.container, "nav").length, 1);
    await act(async () => trigger.click());
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(drawer.getAttribute("inert"), null);
    assert.equal(drawer.getAttribute("role"), "dialog");
    assert.equal(byTag(view.container, "nav").length, 1);
  } finally {
    await view.unmount();
    dom.win.matchMedia = originalMatchMedia;
  }
});

test("T-4/T-5 menu móvel preserva permissão e fecha ao navegar", async () => {
  const originalMatchMedia = dom.win.matchMedia;
  dom.win.matchMedia = () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as MediaQueryList;
  seed({ roles: ["Administrador"], permissions: ["dashboard:view"] });
  const view = await mount("/dashboard");
  try {
    const trigger = elements(view.container, (el) => el.getAttribute("aria-label") === "Abrir menu")[0];
    assert.equal(elements(view.container, (el) => el.getAttribute("aria-label")?.startsWith("Abrir notificações") ?? false).length, 0);
    await act(async () => trigger.click());
    const hidden = nav.computeHiddenNavPaths(adaptBackendNavigationMenu(getMockNavigationMenu(undefined)), []);
    const expectedGroups = nav.buildSidebarNav(["Administrador"], hidden, null).map((group) => ({ label: group.label, paths: group.items.map((item) => item.path) }));
    assert.deepEqual(groupsOf(navOf(view.container)), expectedGroups, "gaveta reutiliza os mesmos grupos autorizados");
    const dashboard = elements(navOf(view.container), (el) => el.localName === "a" && text(el).includes("Dashboard"))[0];
    await act(async () => dashboard.click());
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(elements(view.container, (el) => el.getAttribute("aria-current") === "page").length, 1);
  } finally {
    await view.unmount();
    dom.win.matchMedia = originalMatchMedia;
  }
});

test("T-3 Escape e fundo fecham a gaveta e liberam rolagem", async () => {
  const originalMatchMedia = dom.win.matchMedia;
  const originalOverflow = dom.doc.body.style.overflow;
  dom.win.matchMedia = () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as MediaQueryList;
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const trigger = elements(view.container, (el) => el.getAttribute("aria-label") === "Abrir menu")[0];
    await act(async () => trigger.click());
    assert.equal(dom.doc.body.style.overflow, "hidden");
    const drawer = elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ps-drawer"))[0];
    for (const element of elements(drawer, () => true)) Object.assign(element, { getClientRects: () => [{}] });
    const close = elements(drawer, (el) => el.getAttribute("aria-label") === "Fechar menu")[0];
    const sair = elements(drawer, (el) => el.localName === "button" && text(el).trim() === "Sair")[0];
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    assert.equal(dom.doc.activeElement, close, "ao abrir, foco entra na gaveta");
    close.focus();
    await act(async () => { for (const listener of dom.doc.listeners.get("keydown") ?? []) listener({ key: "Tab", shiftKey: true, preventDefault: () => undefined }); });
    assert.equal(dom.doc.activeElement, sair, "Shift+Tab no primeiro controle volta ao último");
    await act(async () => { for (const listener of dom.doc.listeners.get("keydown") ?? []) listener({ key: "Tab", shiftKey: false, preventDefault: () => undefined }); });
    assert.equal(dom.doc.activeElement, close, "Tab no último controle volta ao primeiro");
    await act(async () => {
      for (const listener of dom.doc.listeners.get("keydown") ?? []) listener({ key: "Escape", preventDefault: () => undefined });
    });
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(dom.doc.body.style.overflow, originalOverflow);
    await act(async () => trigger.click());
    const backdrop = elements(view.container, (el) => (el.getAttribute("class") ?? "").includes("ps-drawer-backdrop"))[0];
    assert.ok(backdrop);
    await act(async () => backdrop.click());
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
  } finally {
    await view.unmount();
    dom.win.matchMedia = originalMatchMedia;
  }
});

test("T-4 breakpoint fecha gaveta e preserva recolhimento desktop", async () => {
  const originalMatchMedia = dom.win.matchMedia;
  let onChange: (() => void) | undefined;
  const query = { matches: false, addEventListener: (_: string, listener: () => void) => { onChange = listener; }, removeEventListener: () => undefined };
  dom.win.matchMedia = () => query as MediaQueryList;
  seed({ roles: ["Administrador"] });
  const view = await mount("/dashboard");
  try {
    const aside = byTag(view.container, "aside")[0];
    const collapse = elements(view.container, (el) => el.getAttribute("aria-label") === "Recolher menu")[0];
    await act(async () => collapse.click());
    assert.equal(aside.getAttribute("data-estado"), "recolhida");
    query.matches = true;
    await act(async () => onChange?.());
    assert.equal(aside.getAttribute("data-estado"), "aberta", "na gaveta os rótulos aparecem");
    const trigger = elements(view.container, (el) => el.getAttribute("aria-label") === "Abrir menu")[0];
    await act(async () => trigger.click());
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    query.matches = false;
    await act(async () => onChange?.());
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(aside.getAttribute("data-estado"), "recolhida", "estado desktop preservado");
  } finally {
    await view.unmount();
    dom.win.matchMedia = originalMatchMedia;
  }
});

test("T-6 CSS do shell móvel e desktop mantém dimensões e tokens", () => {
  const css = readFileSync(new URL("../src/styles/marca.css", import.meta.url), "utf8");
  assert.match(css, /\.ps-sb\[data-estado="recolhida"\]\s*\{\s*width:\s*74px/);
  assert.match(css, /\.ps-sb\s*\{[^}]*width:\s*236px/s);
  const mobile = /@media\s*\(max-width:\s*600px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(mobile, /\.ps-palco\s*\{[^}]*height:\s*100dvh;[^}]*min-height:\s*0/s);
  assert.match(mobile, /\.ps-drawer\s*\{[^}]*position:\s*fixed;[^}]*visibility:\s*hidden/s);
  assert.match(mobile, /\.ps-mobile-menu-button\s*\{[^}]*width:\s*44px;\s*height:\s*44px/s);
  assert.match(mobile, /\.ps-drawer-close\s*\{[^}]*width:\s*44px;\s*height:\s*44px/s);
  assert.match(mobile, /\.ps-mobile-menu-button:focus-visible\s*\{[^}]*var\(--ps-foco\)/s);
});

test("T-7 shell preserva conteúdo em estados da rota sem máscara fechada", async () => {
  const originalMatchMedia = dom.win.matchMedia;
  dom.win.matchMedia = () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }) as MediaQueryList;
  try {
    for (const state of ["Carregando", "Nenhum registro", "Erro ao carregar", "Acesso não permitido", "Dados desatualizados"]) {
      seed({ roles: ["Administrador"] });
      const view = await mount("/dashboard", state);
      try {
        const scroll = elements(view.container, (el) => (el.getAttribute("class") ?? "").includes("ps-conteudo__rolagem"))[0];
        assert.match(text(scroll), new RegExp(state));
        assert.equal(elements(view.container, (el) => (el.getAttribute("class") ?? "").includes("ps-drawer-backdrop")).length, 0);
        assert.equal(elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ps-drawer"))[0].getAttribute("inert"), "");
      } finally { await view.unmount(); }
    }
  } finally { dom.win.matchMedia = originalMatchMedia; }
});
