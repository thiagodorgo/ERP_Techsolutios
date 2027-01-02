import { fleetSession } from "./helpers/fleet-session";
import { fixtureMenuMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import type { PaletteItem, PaletteSource } from "../src/components/command-palette/sources";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";
import {
  buildCommandDestinations,
  filterDestinations,
  isOpenShortcut,
  nextIndex,
  resolvePaletteKey,
  type CommandDestination,
} from "../src/components/command-palette/logic";

const dom = installMiniDom();
Object.assign(globalThis, {
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => undefined,
});
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { CommandPalette, CommandPaletteView } = await import("../src/components/command-palette/CommandPalette");
const { usePaletteSource } = await import("../src/components/command-palette/sources");
const { useReportPaletteSource } = await import("../src/modules/report-common/useReportPaletteSource");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");

// Papel amplo (gestor vê os 5 grupos da sidebar); a paleta filtra ainda por permissão
// real. Concede só um subconjunto para provar que oculta o que o papel NÃO pode acessar.
const GESTOR_ROLES = ["Gestor Operacional"];
const GRANTED = new Set(["dashboard:read", "work_orders:read", "notifications:read"]);
const canGranted = (permission: string) => GRANTED.has(permission);
const canAll = () => true;

// ── 1. Abre com Ctrl+K e ⌘K (preventDefault no atalho); ignora outras teclas ──
test("paleta: atalho Ctrl+K e ⌘K abrem; outras combinações não", () => {
  assert.equal(isOpenShortcut({ ctrlKey: true, key: "k" }), true);
  assert.equal(isOpenShortcut({ metaKey: true, key: "K" }), true);
  assert.equal(isOpenShortcut({ ctrlKey: true, key: "j" }), false);
  assert.equal(isOpenShortcut({ key: "k" }), false);
});

// ── 2. Lista SÓ destinos permitidos p/ o papel (mock permissions) e OCULTA o resto ──
test("paleta: destinos filtrados pela permissão do papel (oculta não-permitidos)", () => {
  const paths = buildCommandDestinations(GESTOR_ROLES, canGranted).map((d) => d.path);

  // Permitidos (permissão concedida) aparecem.
  assert.ok(paths.includes("/dashboard"), "Dashboard visível");
  assert.ok(paths.includes("/work-orders"), "Ordens de Serviço visível");
  assert.ok(paths.includes("/notifications"), "Notificações visível");

  // Sem a permissão correspondente → ocultos, mesmo que a sidebar do papel os liste.
  assert.equal(paths.includes("/finance"), false, "Financeiro oculto");
  assert.equal(paths.includes("/users"), false, "Usuários oculto");
  assert.equal(paths.includes("/cadastros/viaturas"), false, "Viaturas oculto");
  assert.equal(paths.includes("/inventory"), false, "Estoque oculto");
});

// ── 3. Digitar filtra por rótulo, sem sensibilidade a acento ──
test("paleta: filtro por texto casa rótulo sem acento-sensível", () => {
  const all = buildCommandDestinations(GESTOR_ROLES, canAll);

  // "servico" (sem cedilha) casa "Serviços"; "" retorna todos.
  const servicos = filterDestinations(all, "servico").map((d) => d.path);
  assert.ok(servicos.includes("/cadastros/servicos"));
  assert.equal(filterDestinations(all, "").length, all.length);

  // Filtro estreita o conjunto.
  const ordens = filterDestinations(all, "ordens");
  assert.ok(ordens.every((d) => /ordens/i.test(d.label)));
  assert.ok(ordens.length < all.length);
});

// ── 4. Enter navega ao destino selecionado ──
test("paleta: Enter resolve navegação para a rota do item ativo", () => {
  const results: CommandDestination[] = [
    { label: "Dashboard", path: "/dashboard", group: "" },
    { label: "Ordens de Serviço", path: "/work-orders", group: "" },
  ];
  assert.deepEqual(resolvePaletteKey("Enter", results, 1), { type: "navigate", path: "/work-orders" });
  // Lista vazia → Enter não navega.
  assert.deepEqual(resolvePaletteKey("Enter", [], 0), { type: "none" });
});

// ── 5. Esc fecha ──
test("paleta: Esc resolve fechamento", () => {
  assert.deepEqual(resolvePaletteKey("Escape", [], 0), { type: "close" });
});

// ── Setas movem a seleção de forma circular ──
test("paleta: setas movem a seleção com rolagem circular", () => {
  const results: CommandDestination[] = [
    { label: "A", path: "/a", group: "" },
    { label: "B", path: "/b", group: "" },
    { label: "C", path: "/c", group: "" },
  ];
  assert.deepEqual(resolvePaletteKey("ArrowDown", results, 0), { type: "move", index: 1 });
  assert.deepEqual(resolvePaletteKey("ArrowUp", results, 0), { type: "move", index: 2 });
  assert.equal(nextIndex(2, 1, 3), 0);
});

// ── 6. "Nenhum resultado" quando o filtro não casa nada ──
test("paleta: sem match retorna vazio e a view mostra 'Nenhum resultado'", () => {
  const all = buildCommandDestinations(GESTOR_ROLES, canAll);
  assert.equal(filterDestinations(all, "zzzz-nao-existe").length, 0);

  const html = renderToString(
    <CommandPaletteView
      query="zzzz-nao-existe"
      results={[]}
      activeIndex={0}
      onQueryChange={() => {}}
      onKeyDown={() => {}}
      onSelect={() => {}}
    />,
  );
  assert.match(html, /Nenhum resultado/);
  assert.doesNotMatch(html, /role="option"/);
});

// ── 7. a11y: campo ancorado (sem diálogo, sem véu) + listbox/option + aria-selected/activedescendant ──
test("paleta: a11y (combobox, listbox, option ativo) e rótulos PT-BR permitidos", () => {
  const results = buildCommandDestinations(GESTOR_ROLES, canGranted);
  const html = renderToString(
    <CommandPaletteView
      query=""
      results={results}
      activeIndex={0}
      onQueryChange={() => {}}
      onKeyDown={() => {}}
      onSelect={() => {}}
    />,
  );

  assert.match(html, /role="search"/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /aria-controls="command-palette-list"/);
  assert.doesNotMatch(html, /role="dialog"|aria-modal|ui-overlay/);
  assert.match(html, /aria-label="Ir para"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /role="option"/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /aria-activedescendant="command-palette-list-option-0"/);

  // Só rótulos PT-BR de destinos permitidos; nada não-permitido.
  assert.match(html, /Dashboard/);
  assert.match(html, /Ordens de Serviço/);
  assert.match(html, /Notificações/);
  assert.doesNotMatch(html, /Financeiro/);
  assert.doesNotMatch(html, />Usuários</);
});

// ── 8. A regra de módulo do menu lateral vale na paleta, para toda entrada ──
test("paleta: o que o menu lateral esconde por módulo desligado não é oferecido", () => {
  const all = buildCommandDestinations(GESTOR_ROLES, canAll, fleetSession("manager")).map((d) => d.path);
  assert.ok(all.includes("/finance") && all.includes("/cadastros/viaturas"));
  const permissions = ["financial_entries:read", "vehicles:read", "screen:registry.vehicles", "dashboard:read"];
  const can = (permission: string) => permissions.includes(permission);
  const session = (items: readonly string[]) => ({
    permissions,
    menu: { items: items.map((path) => ({ path })), governedPaths: all, enabledModules: [] },
  });
  const offered = (items: readonly string[]) => buildCommandDestinations(GESTOR_ROLES, can, session(items)).map((d) => d.path);

  // Controle: com a entrada no menu do servidor, ela aparece.
  assert.ok(offered(["/finance", "/cadastros/viaturas"]).includes("/finance"));
  // Módulo desligado: o servidor governa o caminho e não o devolve no menu.
  assert.equal(offered(["/cadastros/viaturas"]).includes("/finance"), false, "Financeiro oculto");
  assert.ok(offered(["/cadastros/viaturas"]).includes("/cadastros/viaturas"));
  // Sem a chave da tela a rota nega: não é oferecido, mesmo com a leitura.
  const semTela = (permission: string) => permission !== "screen:registry.vehicles" && can(permission);
  assert.equal(buildCommandDestinations(GESTOR_ROLES, semTela, session(["/cadastros/viaturas"])).some((d) => d.path === "/cadastros/viaturas"), false);
  // Vale para todas as entradas: menu vazio com tudo governado não oferece nada.
  assert.deepEqual(offered([]), []);
});

test("paleta descarta registros de uma página que saiu durante a consulta", async () => {
  const { findPaletteItems, registerPaletteSource } = await import("../src/components/command-palette/sources");
  let finish!: (items: { id: string; label: string; open: () => void }[]) => void;
  const unregister = registerPaletteSource(() => new Promise((resolve) => { finish = resolve; }));
  const pending = findPaletteItems("veículo");
  unregister();
  finish([{ id: "registro", label: "Veículo de teste", open: () => {} }]);
  assert.deepEqual(await pending, []);
});

const item = (label: string): PaletteItem => ({ id: label, label, open: () => undefined });
const stock: PaletteSource = () => [item("Estoque atual")];
const staticDestinations: readonly CommandDestination[] = [{ label: "Registro de atividades", path: "/atividades", group: "" }];
const navigation = { get effectivePermissions() { return fixtureMenuMetadata().effectivePermissions; }, allowedScreenPermissions: [], loading: false, error: null, refetch: async () => undefined };

function RegisteredScreen({ source }: { source: PaletteSource | null }) {
  usePaletteSource(source);
  return null;
}

function OrganizationScreen() {
  const { activeContext } = useTenantContext();
  const name = activeContext?.tenantName;
  const source = React.useCallback(() => name ? [item(`Registro da ${name}`)] : [], [name]);
  usePaletteSource(source);
  return null;
}

async function mountPalette(t: import("node:test").TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  dom.storage.clear();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  });
  const render = (screen: React.ReactNode) => act(async () => {
    root.render(
      <MemoryRouter>
        <AuthProvider>
          <TenantProvider>
            <PermissionSnapshotProvider navigation={navigation}>
              <CommandPalette open onClose={() => undefined} destinations={staticDestinations} />
              {screen}
            </PermissionSnapshotProvider>
          </TenantProvider>
        </AuthProvider>
      </MemoryRouter>,
    );
  });
  return {
    render,
    type: (value: string) => act(async () => {
      const [field] = elements(container, (el) => el.getAttribute("role") === "combobox");
      assert.ok(field, "paleta aberta");
      (propsOf(field).onChange as (event: { target: { value: string } }) => void)({ target: { value } });
    }),
    runSearch: () => act(async () => t.mock.timers.tick(200)),
    options: () => elements(container, (el) => el.getAttribute("role") === "option").map(text),
    empty: () => elements(container, (el) => (el.getAttribute("class") ?? "") === "command-palette__empty").map(text),
    alerts: () => elements(container, (el) => el.getAttribute("role") === "alert").map(text),
  };
}

test("paleta: só diz 'Nenhum resultado' depois de procurar os registros da tela", async (t) => {
  const palette = await mountPalette(t);
  await palette.render(null);
  await palette.type("KRD8E26");
  assert.deepEqual(palette.empty(), ["Nenhuma tela com esse nome. Para achar um registro, abra a lista dele."], "tela sem busca de registros: não trava em Buscando");

  // A lista se inscreve depois que a pessoa já digitou.
  const nothing: PaletteSource = () => [];
  await palette.render(<RegisteredScreen source={nothing} />);
  assert.deepEqual(palette.empty(), ["Buscando…"]);
  await palette.runSearch();
  assert.deepEqual(palette.empty(), ["Nenhum resultado"]);
  await palette.type("K");
  assert.deepEqual(palette.empty(), ["Continue digitando para buscar nesta tela."]);
});

test("J1-04 · 403 com a paleta aberta retira só os resultados da fonte recusada", async (t) => {
  const palette = await mountPalette(t);
  function ReportScreen({ response }: { response: Response }) {
    const source = React.useCallback(() => [item("Registro de contas")], []);
    useReportPaletteSource(response.status === 403 ? null : source);
    return null;
  }
  const screen = (status: number) => <>
    <ReportScreen response={new Response(null, { status })} />
    <RegisteredScreen source={stock} />
  </>;
  await palette.render(screen(200));
  await palette.type("registro");
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Registro de contas", "Estoque atual", "Registro de atividades"]);

  await palette.render(screen(403));
  assert.deepEqual(palette.options(), ["Estoque atual", "Registro de atividades"]);
});

test("J1-04 · troca de organização retira o resultado anterior sem mudar a consulta", async (t) => {
  const palette = await mountPalette(t);
  const contextKey = "erp-techsolutions.active-context";
  const organization = (tenantName: string) => JSON.stringify({ tenantId: tenantName, tenantName, role: "Administrador" });
  dom.storage.set(contextKey, organization("Serra"));
  await palette.render(<OrganizationScreen />);
  await palette.type("registro");
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Registro da Serra", "Registro de atividades"]);

  await act(async () => {
    const value = organization("Vale");
    dom.storage.set(contextKey, value);
    const event = { type: "storage", key: contextKey, newValue: value };
    dom.win.dispatchEvent(event);
  });
  assert.deepEqual(palette.options(), ["Registro de atividades"]);
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Registro da Vale", "Registro de atividades"]);
});

test("J1-04 · ao sair da tela a paleta aberta retira os resultados sem redigitar", async (t) => {
  const palette = await mountPalette(t);
  await palette.render(<RegisteredScreen source={stock} />);
  await palette.type("registro");
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Estoque atual", "Registro de atividades"]);

  await palette.render(null);
  assert.deepEqual(palette.options(), ["Registro de atividades"]);
});

test("J1-04 · resposta atrasada de registro removido não volta com o mesmo callback", async (t) => {
  const palette = await mountPalette(t);
  let resolveOld!: (items: readonly PaletteItem[]) => void;
  const old = new Promise<readonly PaletteItem[]>((resolve) => { resolveOld = resolve; });
  const source = t.mock.fn<PaletteSource>(() => old);
  await palette.render(<RegisteredScreen source={source} />);
  await palette.type("registro");
  await palette.runSearch();
  assert.equal(source.mock.callCount(), 1);

  await palette.render(null);
  source.mock.mockImplementation(() => [item("Registro atual")]);
  await palette.render(<RegisteredScreen source={source} />);
  await act(async () => resolveOld([item("Registro atrasado")]));
  assert.deepEqual(palette.options(), ["Registro de atividades"]);
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Registro atual", "Registro de atividades"]);
});

test("paleta: falha de uma consulta avisa e mantém resultados de fontes que responderam", async (t) => {
  const palette = await mountPalette(t);
  const fail: PaletteSource = async () => { throw new Error("Falha de consulta"); };
  await palette.render(<><RegisteredScreen source={stock} /><RegisteredScreen source={fail} /></>);
  await palette.type("registro");
  await palette.runSearch();
  assert.deepEqual(palette.options(), ["Estoque atual", "Registro de atividades"]);
  assert.deepEqual(palette.alerts(), ["Não foi possível buscar os registros da tela."]);
});
