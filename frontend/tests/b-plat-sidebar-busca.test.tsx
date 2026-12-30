import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-PLAT-SIDEBAR-BUSCA — a busca da sidebar do console da plataforma (a mesma do ERP, com os destinos do console).
//   T-01  botão e Ctrl+K abrem a busca; os destinos são exatamente os itens do menu do console, nenhum da organização;
//   T-02  Enter e clique navegam; Esc fecha e devolve o foco ao botão;
//   T-03  item sem permissão não aparece na busca;
//   T-04  não sobra a busca decorativa da barra de cima;
//   T-05  no ERP a busca não mostra item do console.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
// O mini-DOM não traz requestAnimationFrame (a busca usa para focar o campo ao abrir).
Object.assign(globalThis, {
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { platformMenuGroups } = await import("../src/navigation/platformNavigation");
const { buildCommandDestinations } = await import("../src/components/command-palette/logic");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;

const FULL = {
  roles: ["Super Admin"],
  permissions: ["platform:health:read", "platform:tenants:read", "platform:cloud-cost-allocation:read", "platform:billing:read"],
} as const;

function seed(permissions: readonly string[] = FULL.permissions) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, name: "Marina Exemplo", permissions: [...permissions], roles: [...FULL.roles] } as typeof mockSession.user });
}

let lastPath = "";
function PathProbe() {
  lastPath = useLocation().pathname;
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
          h(Routes, null, h(Route, { element: h(PlatformLayout) }, h(Route, { path: "*", element: h("p", null, "pagina") }))),
        ),
      ),
    ),
  );
}

async function mount(path = "/platform/overview") {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(tree(path) as never));
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const classOf = (el: MiniDomElement) => (el.getAttribute("class") ?? "").split(/\s+/);
const botao = (root: MiniDomElement) => elements(root, (el) => classOf(el).includes("ps-sb__busca"))[0];
const dialogo = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "search");
const veus = (root: MiniDomElement) => elements(root, (el) => classOf(el).includes("ui-overlay") || el.getAttribute("role") === "dialog" || el.getAttribute("aria-modal") === "true");
const opcoes = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "option").map((el) => text(el).trim());
const campo = (root: MiniDomElement) => elements(root, (el) => el.localName === "input" && el.getAttribute("role") === "combobox")[0];
const ctrlK = () => (globalThis.window as unknown as { dispatchEvent: (e: unknown) => boolean }).dispatchEvent({ type: "keydown", key: "k", ctrlKey: true, preventDefault() {} });
const tecla = (input: MiniDomElement, key: string) => (propsOf(input).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} });

function esperados(permissions: readonly string[] = FULL.permissions) {
  return platformMenuGroups({ roles: FULL.roles, permissions }).flatMap((g) => g.items.map((i) => i.label));
}

test("B-PLAT-SIDEBAR-BUSCA T-01: botão e Ctrl+K abrem a busca com os destinos do console", async () => {
  seed();
  const view = await mount();
  try {
    assert.ok(botao(view.container), "a sidebar do console tem o botão de busca");
    assert.equal(dialogo(view.container).length, 0, "fechada ao montar");
    await act(async () => botao(view.container).click());
    assert.equal(dialogo(view.container).length, 1, "o botão abre a busca");
    assert.equal(veus(view.container).length, 0, "sem véu e sem diálogo no meio da tela");
    assert.ok(botao(view.container).parentNode === dialogo(view.container)[0]!.parentNode, "a lista é ancorada no próprio campo da barra");
    const lista = opcoes(view.container).map((o) => o.replace(/(PRINCIPAL|PLATAFORMA)$/, "").trim());
    assert.deepEqual(lista, esperados(), "destinos = itens do menu do console");
    assert.ok(!lista.includes("Ordens de Serviço") && !lista.includes("Dashboard"), "nenhum destino da organização");
    await act(async () => tecla(campo(view.container), "Escape"));
    assert.equal(dialogo(view.container).length, 0);
    await act(async () => void ctrlK());
    assert.equal(dialogo(view.container).length, 1, "Ctrl+K abre a busca");
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-BUSCA T-02: Enter e clique navegam; Esc fecha e devolve o foco", async () => {
  seed();
  const view = await mount();
  try {
    const gatilho = botao(view.container);
    gatilho.focus();
    await act(async () => gatilho.click());
    await act(async () => (propsOf(campo(view.container)).onChange as (e: unknown) => void)({ target: { value: "Saúde" } }));
    assert.deepEqual(opcoes(view.container).map((o) => o.replace(/(PRINCIPAL|PLATAFORMA)$/, "").trim()), ["Saúde do Sistema"]);
    await act(async () => tecla(campo(view.container), "Enter"));
    assert.equal(lastPath, "/platform/health", "Enter navega");
    assert.equal(dialogo(view.container).length, 0, "fecha ao navegar");

    await act(async () => botao(view.container).click());
    const opcao = elements(view.container, (el) => el.getAttribute("role") === "option").find((el) => text(el).includes("Organizações"))!;
    await act(async () => (propsOf(opcao).onMouseDown as (e: unknown) => void)({ preventDefault() {} }));
    assert.equal(lastPath, "/platform/tenants", "clique navega");

    dom.doc.activeElement = dom.doc.body;
    botao(view.container).focus();
    await act(async () => botao(view.container).click());
    dom.doc.activeElement = campo(view.container);
    await act(async () => tecla(campo(view.container), "Escape"));
    assert.equal(dialogo(view.container).length, 0, "Esc fecha");
    assert.equal(dom.doc.activeElement, botao(view.container), "o foco volta ao botão");
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-BUSCA T-06: Tab sai e fecha a busca, sem prender o foco", async () => {
  seed();
  const view = await mount();
  try {
    botao(view.container).focus();
    await act(async () => botao(view.container).click());
    let preso = false;
    await act(async () => (propsOf(campo(view.container)).onKeyDown as (e: unknown) => void)({ key: "Tab", preventDefault() { preso = true; } }));
    assert.equal(preso, false, "o Tab segue");
    assert.equal(dialogo(view.container).length, 0, "fecha");
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-BUSCA T-03: item sem permissão não aparece na busca", async () => {
  const limitadas = ["platform:health:read"];
  seed(limitadas);
  const view = await mount();
  try {
    await act(async () => botao(view.container).click());
    const lista = opcoes(view.container).map((o) => o.replace(/(PRINCIPAL|PLATAFORMA)$/, "").trim());
    assert.deepEqual(lista, esperados(limitadas));
    assert.ok(!lista.includes("Cobrança") && !lista.includes("Custo da nuvem") && !lista.includes("Organizações"));
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-BUSCA T-04: não sobra a busca decorativa", async () => {
  seed();
  const view = await mount("/platform/health");
  try {
    const header = elements(view.container, (el) => el.localName === "header")[0];
    assert.doesNotMatch(text(header), /Buscar organização, recurso, serviço/);
    assert.equal(elements(header, (el) => el.localName === "svg" && classOf(el).includes("lucide-search")).length, 0);
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-BUSCA T-05: no ERP a busca não mostra item do console", () => {
  for (const roles of [["Gestor Operacional"], ["Super Admin"]]) {
    const paths = buildCommandDestinations(roles, () => true).map((d) => d.path);
    assert.ok(paths.length > 0);
    assert.ok(paths.every((p) => !p.startsWith("/platform")), `sem destino do console para ${roles[0]}`);
  }
});

test("J1-BUSCA: a sugestão exibida sai quando a fonte deixa a tela", { timeout: 5000 }, async () => {
  const { registerPaletteSource } = await import("../src/components/command-palette/sources");
  seed();
  const view = await mount();
  let removeSource = () => {};
  let onQuery!: () => void;
  const queried = new Promise<void>((resolve) => { onQuery = resolve; });
  await act(async () => {
    removeSource = registerPaletteSource(() => {
      onQuery();
      return [{ id: "payout-plate", label: "Repasses · ABC1D · R$ 11,25", open() {} }];
    });
  });
  try {
    await act(async () => botao(view.container).click());
    await act(async () => (propsOf(campo(view.container)).onChange as (event: unknown) => void)({ target: { value: "ABC1D" } }));
    await act(async () => { await queried; });
    assert.deepEqual(opcoes(view.container), ["Repasses · ABC1D · R$ 11,25"]);
    await act(async () => removeSource());
    assert.equal(dialogo(view.container).length, 1);
    assert.deepEqual(opcoes(view.container), []);
  } finally {
    await view.unmount();
    removeSource();
  }
});
