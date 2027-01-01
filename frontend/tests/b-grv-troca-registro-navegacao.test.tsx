import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";

import ts from "typescript";

import { elements, hasClass, installMiniDom, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1b) — o `App` real, com sessão e permissões, em TODA rota com número no endereço (a lista sai
// do próprio `App.tsx`; rota que nascer depois entra sozinha). Nenhuma leitura responde: a tela fica no primeiro estado dela,
// então "é o mesmo nó" só pode ser a mesma tela mantida, nunca coincidência de carregamento.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

// Nenhuma leitura responde. A única exceção é o menu do servidor: a casca só desenha a tela depois de ele dizer o que a
// organização pode abrir; ele responde com o próprio endereço da rota em teste.
let governed: string | null = null;
globalThis.fetch = ((input: RequestInfo | URL) => {
  if (governed && String(input).includes("/navigation/menu")) {
    const item = { id: "rota-do-teste", label: "Rota do teste", path: governed, group: "operations", status: "implemented" };
    return Promise.resolve(new Response(JSON.stringify({ data: [item], metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, governedPaths: [governed], allowedScreenPermissions: [...permissions] } }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  return new Promise<Response>(() => undefined);
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");
const { LEGACY_RECONCILIATION_PERMISSIONS } = await import("../src/modules/legacy-archive/legacy-reconciliation.service");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const h = React.createElement;
const turn = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

// ── as rotas, lidas do App ──────────────────────────────────────────────────────────────────────────────────────
const APP = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const numbered: string[] = [];
const permissions = new Set<string>();
(function visit(node: ts.Node): void {
  if (ts.isJsxAttribute(node) && node.initializer) {
    const name = node.name.getText();
    if (name === "path" && ts.isStringLiteral(node.initializer) && node.initializer.text.includes(":")) numbered.push(node.initializer.text);
    if (/permission/i.test(name)) for (const match of node.initializer.getText().matchAll(/"([^"]+)"/g)) permissions.add(match[1]!);
  }
  ts.forEachChild(node, visit);
})(ts.createSourceFile("App.tsx", APP, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
// A conciliação da carga confere as permissões na própria tela, não na rota.
for (const permission of LEGACY_RECONCILIATION_PERMISSIONS) permissions.add(permission);

// Endereço antigo que só redireciona não tem tela própria: o destino é outra rota desta mesma lista.
const redirects = numbered.filter((route) => new RegExp(`path="${route}"[^/]*?<PermissionGuard[^>]*>\\s*<\\w*Redirect\\b`).test(APP));
for (const route of redirects) numbered.splice(numbered.indexOf(route), 1);

// Rotas com número guardadas por chave de tela (`screen:`): o PermissionGuard delas fecha enquanto o menu é relido.
const SCREEN_KEY_ROUTES = new Set(numbered.filter((route) => APP.split(`path="${route}"`)[1]!.split("<Route")[0]!.includes('"screen:')));

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const addressOf = (route: string, id: string) => route.replace(/:\w+/g, id);

// ── sessão, organização e a outra aba ───────────────────────────────────────────────────────────────────────────
const SESSION_KEY = "erp-techsolutions.auth-session";
const CONTEXT_KEY = "erp-techsolutions.active-context";
const sessionOf = (organization: string, platform: boolean) => ({
  ...mockSession,
  provider: "local-jwt",
  accessToken: `tok-${organization}`,
  refreshToken: `ref-${organization}`,
  tenant: { id: organization, name: organization },
  mustChangePassword: false,
  user: { ...mockSession.user, roles: platform ? ["Super Admin"] : ["Gestor"], backendRoles: [platform ? "platform_admin" : "manager"], permissions: [...permissions] },
});
const contextOf = (organization: string) => ({ tenantId: organization, tenantName: organization, tenantStatus: "active", branchId: organization, branchName: organization, role: "Gestor", permissions: [...permissions], enabledModules: [], scope: "tenant" });

/** O que OUTRA aba grava: muda o armazenamento e chega aqui como evento `storage`. */
async function otherTab(key: string, value: string | null) {
  await act(async () => {
    if (value === null) dom.win.localStorage.removeItem(key);
    else dom.win.localStorage.setItem(key, value);
    dom.win.dispatchEvent({ type: "storage", key, newValue: value } as never);
  });
}

let go: (to: string) => void = () => undefined;
let location = "";
function Probe() {
  const current = useLocation();
  location = `${current.pathname}${current.search}`;
  go = useNavigate();
  return null;
}

async function withApp(address: string, platform: boolean, run: (page: () => MiniDomElement, waiting: () => boolean) => Promise<void>) {
  dom.storage.clear();
  dom.storage.set(SESSION_KEY, JSON.stringify(sessionOf("org-1", platform)));
  dom.storage.set(CONTEXT_KEY, JSON.stringify(contextOf("org-1")));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  /** A tela da rota: o último elemento da área de conteúdo da casca. */
  const find = () => {
    // Enquanto o menu do servidor não responde só há o esqueleto de acesso, que não é a tela da rota.
    if (elements(container, (el) => el.getAttribute("data-testid") === "screen-access-skeleton").length > 0) return null;
    return (elements(container, (el) => hasClass(el, "ps-conteudo__rolagem"))[0]?.childNodes.at(-1) ?? null) as MiniDomElement | null;
  };
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [address] }, h(App), h(Probe)) as never));
    for (const limit = Date.now() + 60_000; !find() && Date.now() < limit; ) await turn();
    assert.equal(location, address, "o App abriu a rota pedida");
    await run(() => {
      const node = find();
      assert.ok(node, `a casca ficou sem tela em ${location}: ${serialize(container).slice(0, 300)}`);
      assert.doesNotMatch(node.textContent, /Acesso não autorizado/, "a tela aberta é a da rota, não a recusa");
      return node;
    }, () => find() === null || !!find()?.textContent.includes("Acesso não autorizado"));
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

test("T-02 de A para B e da organização 1 para a 2, toda rota com número recomeça; mudar só a busca não", async (t) => {
  assert.ok(numbered.length > 0, "nenhuma rota lida do App");
  assert.deepEqual(redirects, ["/administrator/checklists/:checklistId"], "só o endereço antigo do editor fica de fora");
  for (const route of numbered) {
    await t.test(route, async (t) => {
      governed = route;
      await withApp(addressOf(route, A), route.startsWith("/platform/"), async (page, waiting) => {
        const first = page();
        await t.test("só a busca muda: a tela é a mesma", async () => {
          await act(async () => go(`${addressOf(route, A)}?aba=outra`));
          assert.equal(location, `${addressOf(route, A)}?aba=outra`);
          assert.equal(page() === first, true, "aba, filtro e texto ficam");
        });
        await t.test("de A para B a tela recomeça", async () => {
          const before = page();
          await act(async () => go(addressOf(route, B)));
          assert.equal(location, addressOf(route, B));
          assert.equal(page() === before, false, "a tela de A continuou montada no endereço de B");
        });
        await t.test("da organização 1 para a 2 a tela recomeça", async () => {
          const before = page();
          await otherTab(SESSION_KEY, JSON.stringify(sessionOf("org-2", route.startsWith("/platform/"))));
          // Rota guardada também por chave de tela espera o menu novo sem desenhar nada; as outras ficam como estavam.
          if (SCREEN_KEY_ROUTES.has(route)) assert.equal(waiting(), true, "a chave de tela é relida antes de desenhar");
          else assert.equal(page() === before, true, "só a sessão mudou: quem manda é a organização da tela");
          await otherTab(CONTEXT_KEY, JSON.stringify(contextOf("org-2")));
          // A tela da organização 2 só desenha quando o menu dela responde.
          for (let turns = 0; governed && turns < 20; turns += 1) await turn();
          assert.equal(page() === before, false, "a tela da organização 1 continuou montada na 2");
        });
      });
    });
  }
});

test("T-08 organização trocada em outra aba troca nesta; valor ilegível e outra chave não", async () => {
  governed = "/work-orders/:workOrderId";
  await withApp(`/work-orders/${A}`, false, async (page) => {
    const first = page();
    const context = contextOf("org-2");
    for (const [name, key, value] of [
      ["outra chave", "erp-techsolutions.outra-coisa", JSON.stringify(context)],
      ["texto que não é JSON", CONTEXT_KEY, "{org-2"],
      ["JSON sem organização", CONTEXT_KEY, "{}"],
      ["JSON nulo", CONTEXT_KEY, "null"],
      ["a mesma organização", CONTEXT_KEY, JSON.stringify(contextOf("org-1"))],
    ] as const) {
      await otherTab(key, value);
      assert.equal(page() === first, true, `${name}: a tela continua como estava`);
      assert.equal(location, `/work-orders/${A}`, `${name}: não sai da tela`);
    }
    // A outra aba grava a sessão e a organização novas; o menu só é pedido quando as duas concordam.
    await otherTab(SESSION_KEY, JSON.stringify(sessionOf("org-2", false)));
    await otherTab(CONTEXT_KEY, JSON.stringify(context));
    for (let turns = 0; turns < 20; turns += 1) await turn();
    const second = page();
    assert.equal(second === first, false, "a tela recomeça na organização nova");
    await otherTab(CONTEXT_KEY, null);
    for (let round = 0; round < 6 && location !== "/select-context"; round += 1) await turn();
    assert.equal(location, "/select-context", "sem organização, esta aba também vai para a escolha");
  });
});
