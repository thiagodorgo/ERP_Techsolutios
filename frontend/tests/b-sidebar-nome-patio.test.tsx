import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// B-SIDEBAR-NOME-PATIO (D-DONO-0101-SIDEBAR-NOME-DO-PATIO) — o `AppShell` montado de verdade: a caminhonete e, ao lado, o
// nome da organização ou do pátio. Aceite A1–A8. Nenhum nome é fixo: todos vêm da sessão ou do servidor dublado.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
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
const { useRef } = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useNavigate } = await import("react-router-dom");
const { AppShell } = await import("../src/layouts/AppShell");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { PATIOSUL_CAMINHONETE } = await import("../src/brand/patiosul");
const { updateYard } = await import("../src/modules/patios/yards/yards.service");
const { PatioDetailPage } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
const { useSidebarPlaceName } = await import("../src/modules/context/useSidebarPlaceName");
const { stampRequest, useAnnounceOpenYard } = await import("../src/modules/patios/yards/openYard");

const { fixtureNavigationMenu } = await import("./helpers/fixture-menu");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 0)); });

const CONTEXT_KEY = "erp-techsolutions.active-context";

type Org = { id: string; name: string; onlyYard: { id: string; name: string } | null; yards: Record<string, string> };
const ORG_A: Org = { id: "org-a", name: "Organização Alfa", onlyYard: null, yards: { p1: "Pátio Primeiro", p2: "Pátio Segundo" } };
const ORG_B: Org = { id: "org-b", name: "Organização Beta", onlyYard: null, yards: {} };

function contextOf(org: Org, permissions: string[]) {
  return { tenantId: org.id, tenantName: org.name, tenantStatus: "active", branchId: org.id, branchName: org.name, role: "Administrador", permissions, enabledModules: [], scope: "tenant" };
}

function seed(org: Org, permissions = ["dashboard:view", "yard:read"]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { id: org.id, name: org.name }, user: { ...mockSession.user, roles: ["Administrador"], permissions } });
  dom.storage.set(CONTEXT_KEY, JSON.stringify(contextOf(org, permissions)));
}

/** O servidor dublado: `/me` e `/yards/:id` respondem pela organização que o token "tem" no momento. */
function server(t: { mock: { method: typeof test.mock.method } }, current: () => Org, options: { me?: () => Promise<Response> | Response; yard?: () => Response } = {}) {
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/navigation/menu")) return Response.json(fixtureNavigationMenu(undefined));
    const org = current();
    if (/\/me$/.test(url)) return options.me ? options.me() : Response.json({ data: { tenant: { id: org.id, name: org.name }, onlyYard: org.onlyYard } });
    const yard = /\/yards\/([^/?]+)$/.exec(url)?.[1];
    if (yard) {
      if (options.yard) return options.yard();
      if (init?.method === "PATCH") org.yards[yard] = (JSON.parse(String(init.body)) as { name: string }).name;
      return Response.json({ data: { id: yard, name: org.yards[yard] } });
    }
    return Response.json({ data: [] });
  });
}

let go: (path: string) => void = () => undefined;
function Probe() {
  go = useNavigate();
  return null;
}

async function mount(path: string) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [path] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
          h(Probe),
          h(Routes, null, h(Route, { element: h(AppShell) },
            h(Route, { path: "/patios/patios/:yardId/*", element: h(PatioDetailPage) }),
            h(Route, { path: "*", element: h("p", null, "conteúdo") }))))))) as never,
    );
  });
  await settle();
  const view = container as MiniDomElement;
  const byClass = (name: string) => elements(view, (el) => (el.getAttribute("class") ?? "").split(" ").includes(name));
  return {
    mark: () => byClass("ps-sb__marca")[0],
    truck: () => byClass("ps-sb__caminhonete")[0],
    name: () => { const found = byClass("ps-sb__nome")[0]; return found ? text(found) : null; },
    nameElement: () => byClass("ps-sb__nome")[0],
    click: async (label: string) => {
      const button = elements(view, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
      const key = Object.keys(button).find((property) => property.startsWith("__reactProps"))!;
      await act(async () => (button as unknown as Record<string, { onClick: () => void }>)[key].onClick());
    },
    go: async (next: string) => { await act(async () => go(next)); await settle(); },
    unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); },
  };
}

test("A1 organização com vários pátios: a caminhonete e o nome da organização do cadastro; o logo completo saiu", async (t) => {
  server(t, () => ORG_A);
  seed(ORG_A);
  const view = await mount("/dashboard");
  try {
    assert.equal(view.name(), "Organização Alfa");
    assert.equal(view.truck().getAttribute("src"), PATIOSUL_CAMINHONETE);
    assert.equal(elements(view.mark(), (el) => el.localName === "img").length, 1, "uma imagem só, sem o logo completo");
  } finally { await view.unmount(); }
});

test("A2 abrir o pátio A, depois o B, depois voltar à lista", async (t) => {
  const org: Org = { ...ORG_A, yards: { ...ORG_A.yards } };
  server(t, () => org);
  seed(org);
  const view = await mount("/patios/patios");
  try {
    assert.equal(view.name(), "Organização Alfa");
    await view.go("/patios/patios/p1");
    assert.equal(view.name(), "Pátio Primeiro");
    await view.go("/patios/patios/p2/areas");
    assert.equal(view.name(), "Pátio Segundo", "página filha do pátio também");
    await view.go("/patios/patios");
    assert.equal(view.name(), "Organização Alfa");
  } finally { await view.unmount(); }
});

test("A2 falha ao ler o pátio: só a caminhonete, nunca o nome do anterior nem o da organização", async (t) => {
  let fail = false;
  server(t, () => ORG_A, { yard: () => fail ? Response.json({}, { status: 500 }) : Response.json({ data: { id: "p1", name: "Pátio Primeiro" } }) });
  seed(ORG_A);
  const view = await mount("/patios/patios/p1");
  try {
    assert.equal(view.name(), "Pátio Primeiro");
    fail = true;
    await view.go("/patios/patios/p2");
    assert.equal(view.name(), null);
    assert.ok(view.truck());
  } finally { await view.unmount(); }
});

test("A3 quem só alcança um pátio vê sempre o nome dele, também sem a permissão de ver pátios", async (t) => {
  const org: Org = { ...ORG_A, onlyYard: { id: "p1", name: "Pátio Único" } };
  server(t, () => org);
  for (const permissions of [["dashboard:view", "yard:read"], ["dashboard:view"]]) {
    seed(org, permissions);
    const view = await mount("/dashboard");
    try {
      assert.equal(view.name(), "Pátio Único");
      await view.go("/work-orders");
      assert.equal(view.name(), "Pátio Único");
    } finally { await view.unmount(); }
  }
});

test("A3 pátio único renomeado: o menu relê sem recarregar a página", async (t) => {
  const org: Org = { ...ORG_A, onlyYard: { id: "p1", name: "Pátio Único" }, yards: { p1: "Pátio Único" } };
  server(t, () => org);
  seed(org);
  const view = await mount("/dashboard");
  try {
    org.onlyYard = { id: "p1", name: "Pátio Renomeado" };
    await act(async () => { await updateYard({ token: "t", tenantId: org.id }, "p1", { name: "Pátio Renomeado" }); });
    await settle();
    assert.equal(view.name(), "Pátio Renomeado");
  } finally { await view.unmount(); }
});

test("A3 pátio único renomeado em outra sessão: a ficha dá o nome novo, e ele fica ao sair dela, sem reler o /me", async (t) => {
  const org: Org = { ...ORG_A, onlyYard: { id: "p1", name: "Nome antigo" }, yards: { p1: "Nome antigo", p2: "Pátio Inativo" } };
  let reads = 0;
  server(t, () => org, { me: () => { reads += 1; return Response.json({ data: { tenant: { id: org.id }, onlyYard: org.onlyYard } }); } });
  seed(org);
  const view = await mount("/dashboard");
  try {
    assert.equal(view.name(), "Nome antigo");
    org.yards.p1 = "Nome atualizado";
    await view.go("/patios/patios/p1");
    assert.equal(view.name(), "Nome atualizado", "na ficha vale o nome que a ficha leu");
    await view.go("/dashboard");
    assert.equal(view.name(), "Nome atualizado", "ao sair não volta ao nome antigo");
    // Outro pátio aberto (um inativo): a barra mostra a página, mas o pátio único não muda de nome.
    await view.go("/patios/patios/p2");
    assert.equal(view.name(), "Pátio Inativo");
    await view.go("/dashboard");
    assert.equal(view.name(), "Nome atualizado");
    assert.equal(reads, 1, "nenhuma leitura do /me a mais por navegação");
  } finally { await view.unmount(); }
});

test("A4 recolhida: o nome sai da vista (continua para o leitor de tela) e fica a caminhonete", async (t) => {
  server(t, () => ORG_A);
  seed(ORG_A);
  const view = await mount("/dashboard");
  try {
    await view.click("Recolher menu");
    assert.equal(view.name(), "Organização Alfa", "o texto continua na página para o leitor de tela");
    assert.equal(view.mark().getAttribute("title"), "Organização Alfa");
    assert.ok(!view.nameElement().getAttribute("title"));
    const css = stylesheet();
    const hidden = rules(css).find(([selector]) => selector.includes('[data-estado="recolhida"] .ps-sb__nome'));
    assert.match(hidden?.[1] ?? "", /position:\s*absolute[\s\S]*width:\s*1px[\s\S]*overflow:\s*hidden/);
  } finally { await view.unmount(); }
});

test("A5 nome comprido: até duas linhas e reticências, o nome inteiro no title, e o sino não encolhe", async (t) => {
  const long = "Organização de Pátios e Guinchos do Extremo Noroeste Paranaense";
  server(t, () => ({ ...ORG_A, name: long }));
  seed({ ...ORG_A, name: long });
  const view = await mount("/dashboard");
  try {
    assert.equal(view.name(), long);
    assert.equal(view.nameElement().getAttribute("title"), long);
    const css = stylesheet();
    const name = ruleOf(css, ".ps-sb__nome");
    for (const part of [/min-width:\s*0/, /display:\s*-webkit-box/, /-webkit-line-clamp:\s*2/, /overflow:\s*hidden/, /overflow-wrap:\s*anywhere/]) assert.match(name, part);
    assert.match(ruleOf(css, ".ps-sb__marca"), /flex:\s*1;\s*min-width:\s*0/);
    assert.match(ruleOf(css, ".ps-sb__btn"), /flex-shrink:\s*0/);
  } finally { await view.unmount(); }
});

test("A6 troca de organização não deixa o nome anterior: enquanto a resposta não é da nova, só a caminhonete", async (t) => {
  let token = ORG_A;
  server(t, () => token);
  seed(ORG_A);
  const view = await mount("/dashboard");
  try {
    assert.equal(view.name(), "Organização Alfa");
    const switchContext = async (org: Org) => {
      const value = JSON.stringify(contextOf(org, ["dashboard:view", "yard:read"]));
      dom.storage.set(CONTEXT_KEY, value);
      await act(async () => { dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: CONTEXT_KEY, newValue: value })); });
      await settle();
    };
    // A organização da tela já é a B, mas o servidor ainda responde pela A: nenhum nome.
    await switchContext(ORG_B);
    assert.equal(view.name(), null);
    token = ORG_B;
    await switchContext(ORG_A);
    await switchContext(ORG_B);
    assert.equal(view.name(), "Organização Beta");
  } finally { await view.unmount(); }
});

test("A6 carregando, ou com a leitura recusada ou sem o campo, só a caminhonete", async (t) => {
  const cases: ReadonlyArray<readonly [string, () => Promise<Response> | Response]> = [
    ["carregando", () => new Promise<Response>(() => undefined)],
    ["erro", () => Response.json({}, { status: 500 })],
    ["sem o campo", () => Response.json({ data: { tenant: { id: ORG_A.id } } })],
  ];
  for (const [label, me] of cases) {
    server(t, () => ORG_A, { me });
    seed(ORG_A);
    const view = await mount("/dashboard");
    try {
      assert.equal(view.name(), null, label);
      assert.ok(view.truck(), label);
    } finally { await view.unmount(); }
    t.mock.restoreAll();
  }
});

test("A7 o nome usa a cor forte do menu, sem cor por tema, com contraste legível em todos os temas", () => {
  assert.match(ruleOf(stylesheet(), ".ps-sb__nome"), /color:\s*var\(--ps-sb-texto-forte\)/);
  assert.equal(rules(stylesheet()).filter(([selector]) => /data-tema.*\.ps-sb__nome/.test(selector)).length, 0);
  const tokens = readFileSync(resolve(SRC, "styles/tokens/tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // Cada tema que pinta o menu dá o fundo; sem cor própria para o texto forte, vale a do tema padrão (a primeira).
  const declared = (name: string, body: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(body)?.[1];
  let fallback = "";
  const pairs = rules(tokens).flatMap(([selector, body]) => {
    const background = declared("--ps-sb-solido", body);
    if (!background) return [];
    const color = declared("--ps-sb-texto-forte", body) ?? fallback;
    fallback ||= color;
    return [[selector, color, background] as const];
  });
  assert.ok(pairs.length >= 6, `temas medidos: ${pairs.length}`);
  for (const [selector, color, background] of pairs) assert.ok(contrast(color, background) >= 4.5, `${selector}: ${color} sobre ${background}`);
});

test("A8 o leitor de tela lê o nome uma vez só: a imagem é decorativa", async (t) => {
  server(t, () => ORG_A);
  seed(ORG_A);
  const view = await mount("/dashboard");
  try {
    assert.equal(view.truck().getAttribute("alt"), "");
    assert.equal(text(view.mark()).trim(), "Organização Alfa");
    assert.equal(elements(view.mark(), (el) => Boolean(el.getAttribute("aria-label"))).length, 0);
  } finally { await view.unmount(); }
});

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
function stylesheet(): string {
  return readFileSync(resolve(SRC, "styles/marca.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}
function rules(css: string): Array<readonly [string, string]> {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => [match[1].trim(), match[2]] as const);
}
function ruleOf(css: string, selector: string): string {
  const found = rules(css).find(([name]) => name === selector);
  assert.ok(found, `a regra ${selector} existe`);
  return found[1];
}
function contrast(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [high, low] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

/** O hook sozinho, com a página anunciando o pátio: para o que a tela inteira não deixa montar. */
type HookProps = Parameters<typeof useSidebarPlaceName>[0] & { announce?: { tenantId: string; seq?: number; yard: { id: string; name: string } } };

async function hookView(initial: HookProps) {
  const root = createRoot(dom.doc.createElement("div") as unknown as Element);
  const seen: Array<string | null> = [];
  function Hook(props: HookProps) {
    // Sem carimbo dado, a ficha "pede" o pátio no primeiro desenho dela, depois do menu.
    const own = useRef(0);
    const name = useSidebarPlaceName(props);
    if (props.announce && !own.current) own.current = stampRequest();
    const { announce } = props;
    useAnnounceOpenYard(announce ? { tenantId: announce.tenantId, seq: announce.seq ?? own.current } : null, announce?.yard);
    seen.push(name);
    return null;
  }
  const render = async (props: HookProps) => { await act(async () => root.render(h(Hook, props))); await settle(); };
  await render(initial);
  return { render, seen, value: () => seen[seen.length - 1], unmount: () => act(async () => root.unmount()) };
}

const HOOK_PROPS = { owner: "alice|org-a", context: { tenantId: "org-a", token: "t" }, organizationName: "Org A" };

test("A6 anúncio de pátio de outra organização não vale, mesmo com o mesmo id", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: { tenant: { id: "org-a" }, onlyYard: null } }));
  const view = await hookView({ ...HOOK_PROPS, pathname: "/patios/patios/p1", announce: { tenantId: "org-b", yard: { id: "p1", name: "Nome de B" } } });
  try { assert.equal(view.value(), null); } finally { await view.unmount(); }
});

test("A6 troca de pessoa: com a nova resposta pendente, o nome lido pela anterior não aparece", async (t) => {
  let hold = false;
  t.mock.method(globalThis, "fetch", async () => hold ? new Promise<Response>(() => undefined) : Response.json({ data: { tenant: { id: "org-a" }, onlyYard: { id: "p1", name: "Pátio de Alice" } } }));
  const props = { ...HOOK_PROPS, pathname: "/dashboard" };
  const view = await hookView(props);
  try {
    assert.equal(view.value(), "Pátio de Alice");
    hold = true;
    view.seen.length = 0;
    await view.render({ ...props, owner: "bob|org-a" });
    assert.ok(view.seen.length > 0 && view.seen.every((name) => name === null), JSON.stringify(view.seen));
  } finally { await view.unmount(); }
});

/** Respostas do /me presas na ordem dos pedidos, soltas quando o teste mandar. */
function heldMe() {
  const held: Array<(onlyYard: string | null, tenantId?: string) => Promise<void>> = [];
  const me = () => new Promise<Response>((resolve) => {
    held.push(async (name, tenantId = "org-a") => {
      await act(async () => resolve(Response.json({ data: { tenant: { id: tenantId }, onlyYard: name ? { id: "p1", name } : null } })));
      await settle();
    });
  });
  return { held, me };
}

test("A3 resposta do /me pedida antes da ficha chega depois: não sobrescreve o nome novo", async (t) => {
  const org: Org = { ...ORG_A, yards: { p1: "Nome antigo" } };
  const { held, me } = heldMe();
  server(t, () => org, { me });
  seed(org);
  const view = await mount("/dashboard");
  try {
    await held[0]("Nome antigo");
    assert.equal(view.name(), "Nome antigo");
    await act(async () => { dom.win.dispatchEvent(new Event("yards:changed")); });
    org.yards.p1 = "Nome atualizado";
    await view.go("/patios/patios/p1");
    assert.equal(view.name(), "Nome atualizado");
    await held[1]("Nome antigo");
    assert.equal(view.name(), "Nome atualizado", "na ficha");
    await view.go("/dashboard");
    assert.equal(view.name(), "Nome atualizado", "e ao sair dela");
    // Um pedido feito DEPOIS da ficha é mais novo que ela.
    await act(async () => { dom.win.dispatchEvent(new Event("yards:changed")); });
    await held[2]("Nome ainda mais novo");
    assert.equal(view.name(), "Nome ainda mais novo");
  } finally { await view.unmount(); }
});

test("A6 resposta atrasada de outra organização ou de outra pessoa não entra", async (t) => {
  const { held, me } = heldMe();
  t.mock.method(globalThis, "fetch", me);
  const props = { ...HOOK_PROPS, pathname: "/dashboard" };
  const view = await hookView(props);
  try {
    const orgB = { owner: "alice|org-b", context: { tenantId: "org-b", token: "t" }, organizationName: "Org B", pathname: "/dashboard" };
    await view.render(orgB);
    await held[1](null, "org-b");
    await held[0]("Pátio da organização anterior");
    assert.equal(view.value(), "Org B");
    await view.render({ ...orgB, owner: "bob|org-b", context: { tenantId: "org-b", token: "u" } });
    await view.render({ ...orgB, owner: "carol|org-b", context: { tenantId: "org-b", token: "v" } });
    await held[3](null, "org-b");
    await held[2]("Pátio de Bob", "org-b");
    assert.equal(view.value(), "Org B");
  } finally { await view.unmount(); }
});

test("A3 ficha pedida antes do /me mais novo, ou antes da troca de pessoa, não vence", async (t) => {
  let onlyYard: { id: string; name: string } | null = { id: "p1", name: "Nome do me" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: { tenant: { id: "org-a" }, onlyYard } }));
  const old = stampRequest();
  const announce = { tenantId: "org-a", seq: old, yard: { id: "p1", name: "Nome da ficha antiga" } };
  const props = { ...HOOK_PROPS, pathname: "/patios/patios/p1" };
  const view = await hookView(props);
  try {
    assert.equal(view.value(), "Nome do me");
    view.seen.length = 0;
    await view.render({ ...props, announce });
    await view.render({ ...props, pathname: "/dashboard" });
    assert.ok(view.seen.every((name) => name === "Nome do me"), JSON.stringify(view.seen));
    // Ficha pedida depois do /me vale; trocada a pessoa, a leitura dela não vale mais.
    const page = { ...announce, seq: stampRequest(), yard: { id: "p1", name: "Nome da ficha" } };
    await view.render({ ...props, announce: page });
    assert.equal(view.value(), "Nome da ficha");
    onlyYard = null; // a outra pessoa não alcança um pátio só: nada da ficha lida pela anterior
    view.seen.length = 0;
    await view.render({ ...props, owner: "bob|org-a", announce: page });
    assert.ok(view.seen.every((name) => name === null), JSON.stringify(view.seen));
  } finally { await view.unmount(); }
});
