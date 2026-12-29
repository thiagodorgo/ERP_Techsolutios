import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M09-04b (3B) — pátios da unidade: a tela MONTADA, com um servidor de mentira que segue o contrato de
// GET/PUT /authority-units/:id/yards. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let ticks: (() => void)[] = [];
(dom.win as unknown as { setInterval: unknown }).setInterval = (tick: () => void) => { ticks.push(tick); return 0; };

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthorityUnitsPage, AuthorityUnitYardsRoute } = await import("../src/modules/registry/authority-units/pages/AuthorityUnitsPage");

type Json = Record<string, unknown>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const NORTH = "22222222-2222-4222-8222-222222222221";
const SOUTH = "22222222-2222-4222-8222-222222222222";
const unit = (id: string, name: string, kind: string, parentUnitId: string | null, extra: Json = {}): Json => ({
  id, name, kind, parentUnitId, defaultYardId: NORTH, isActive: true, createdBy: null, updatedBy: null,
  createdAt: "2026-12-20T15:00:00.000Z", updatedAt: "2026-12-21T15:00:00.000Z", ...extra,
});
const profile = (id: string, name: string, extra: Json = {}): Json => ({
  id, name, scope: "PUBLIC_AGREEMENT", appliesToAllYards: true, yardIds: [], ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60,
  auctionEdictBusinessDays: 15, dailyModel: "ROLLING_24H", dailyCap: "SIX_MONTHS", dailyDateMidnightRule: false, dailyDateOvernightRule: false,
  entryCompositionRequired: false, releaseRequirements: [], notes: null, active: true, createdAt: "2026-12-20T15:00:00.000Z", updatedAt: "2026-12-21T15:00:00.000Z", ...extra,
});
const UNITS = () => [
  unit("u-setor", "Setor de Pátio", "SETOR", "u-dele", { isActive: false }),
  unit("u-b", "Órgão B", "ORGAO", null, { defaultYardId: SOUTH }),
  unit("u-dele", "Delegacia Centro", "DELEGACIA", "u-a"),
  unit("u-a", "Órgão A", "ORGAO", null),
];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => reply(status, { error: { code: "X", reason, message: "technical message" } });

const YARD_A = NORTH;
const YARD_B = SOUTH;
const YARD_C = "22222222-2222-4222-8222-222222222223";
const yard = (id: string, name: string, selected: boolean, active = true): Json => ({ id, name, active, selected });

let units: Json[] = [];
let profiles: Json[] = [];
let wholeCompany = true;
let reading: "ok" | "offline" | 403 = "ok";
let writes: { method: string; path: string; body: Json }[] = [];
let yardReads: string[] = [];
let linked: Record<string, { defaultYardId: string | null; items: Json[] }> = {};
let yardReply: ((unitId: string) => Response | Promise<Response> | "offline") | null = null;
let onPut: (body: Json) => Response | "offline" = () => refusal(500, "x");

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const path = url.pathname;
  const yards = /^\/authority-units\/([^/]+)\/yards$/.exec(path);
  if (init?.method === "PUT" && yards) {
    const body = JSON.parse(String(init.body)) as Json;
    writes.push({ method: "PUT", path, body });
    const answer = onPut(body);
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return answer;
  }
  if (init?.method === "PATCH") {
    const id = path.split("/").at(-1)!;
    units = units.map((item) => (item.id === id ? { ...item, ...(JSON.parse(String(init.body)) as Json), updatedAt: "2026-12-29T15:00:00.000Z" } : item));
    return reply(200, { data: units.find((item) => item.id === id) });
  }
  if (path === "/me") return reply(200, { data: { accessScope: { organizationWide: wholeCompany } } });
  if (path === "/yards") return reply(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  if (yards) {
    yardReads.push(yards[1]!);
    if (yardReply) {
      const answer = yardReply(yards[1]!);
      if (answer === "offline") throw new TypeError("Failed to fetch");
      return answer;
    }
    return reply(200, { data: { unitId: yards[1], ...linked[yards[1]!]! } });
  }
  if (reading === 403) return refusal(403, "permission_denied");
  if (path === "/authority-units") return reply(200, { data: units });
  if (path === "/jurisdiction-profiles") return reply(200, { items: profiles, pagination: { limit: 100, offset: 0, total: profiles.length } });
  return refusal(404, "not_found");
}) as typeof fetch;

const ALL = ["authority_units:read", "authority_units:create", "authority_units:update", "jurisdiction:read", "jurisdiction:create", "jurisdiction:update", "yard:read", "screen:registry.authorityUnits"];
type Scene = { readonly permissions?: string[]; readonly url?: string; readonly whole?: boolean; readonly units?: Json[]; readonly profiles?: Json[]; readonly reading?: typeof reading; readonly page?: typeof AuthorityUnitsPage };
async function mount(scene: Scene = {}) {
  const permissions = scene.permissions ?? ALL;
  writes = []; ticks = []; yardReads = [];
  linked = {
    "u-a": { defaultYardId: YARD_A, items: [yard(YARD_A, "Pátio Norte", true), yard(YARD_B, "Pátio Sul", false), yard(YARD_C, "Pátio Velho", false, false)] },
    "u-b": { defaultYardId: YARD_B, items: [yard(YARD_A, "Pátio Norte", false), yard(YARD_B, "Pátio Sul", true)] },
  };
  yardReply = null; onPut = () => refusal(500, "x");
  units = scene.units ?? UNITS(); profiles = scene.profiles ?? []; wholeCompany = scene.whole ?? true; reading = scene.reading ?? "ok";
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["tenant_admin"], permissions } } as never);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  const Page = scene.page ?? AuthorityUnitsPage;
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[scene.url ?? "/cadastros/orgaos-unidades"]}><AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
  });
  await settle();
  return async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
}

const body = () => dom.doc.body as MiniDomElement;
const all = (match: (el: MiniDomElement) => boolean) => elements(body(), match);
const one = (match: (el: MiniDomElement) => boolean, what: string) => {
  const [found] = all(match);
  assert.ok(found, `${what} na tela: ${text(body())}`);
  return found;
};
const named = (label: string) => (el: MiniDomElement) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label);
const says = (phrase: string) => assert.ok(text(body()).includes(phrase), `esperava "${phrase}" em: ${text(body())}`);
const silent = (phrase: string) => assert.ok(!text(body()).includes(phrase), `"${phrase}" não devia aparecer`);
const press = (el: MiniDomElement) => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
const click = async (label: string) => { await act(async () => press(one(named(label), `botão ${label}`))); await settle(); };
const rows = () => all((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function");
const openRow = async (name: string) => { await act(async () => press(rows().find((row) => text(row).includes(name))!)); await settle(); };
const byId = (id: string) => one((el) => el.getAttribute("id") === id, id);
const type = (id: string, value: string) => act(async () => (propsOf(byId(id)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
const send = () => (propsOf(one((el) => el.localName === "form", "formulário")).onSubmit as (event: unknown) => void)({ preventDefault() {} });
const submit = async () => { await act(async () => send()); await settle(); };
const names = () => rows().map((row) => text(elements(row, (el) => el.localName === "strong")[0]!));
const check = (id: string) => act(async () => {
  const label = one((el) => el.localName === "label" && text(el).trim() === id, `pátio ${id}`);
  const box = elements(label, (el) => el.localName === "input")[0]!;
  (propsOf(box).onChange as (event: unknown) => void)({ target: box, currentTarget: box });
});
const openYards = async (name = "Órgão A") => { await openRow(name); };
const saved = (items: Json[], defaultYardId: string) => reply(200, { data: { unitId: "u-a", defaultYardId, items } });

test("o detalhe mostra os pátios vinculados e o padrão que o servidor devolve", async () => {
  const unmount = await mount();
  await openYards();
  says("Pátios vinculados");
  says("Pátio Norte");
  says("Pátio padrão");
  silent("Pátio Velho");
  assert.deepEqual(yardReads, ["u-a"]);
  await unmount();
});

test("sem a permissão de alterar não há botão; sem visão da organização inteira não há seção", async () => {
  let unmount = await mount({ permissions: ["authority_units:read", "screen:registry.authorityUnits"] });
  await openYards();
  says("Pátios vinculados");
  assert.equal(all(named("Alterar pátios")).length, 0);
  await unmount();
  unmount = await mount({ whole: false });
  await openYards();
  silent("Pátios vinculados");
  assert.deepEqual(yardReads, []);
  await unmount();
});

test("vincular outro pátio envia a lista nova, sem reenviar o padrão que não mudou", async () => {
  const unmount = await mount();
  await openYards();
  await click("Alterar pátios");
  silent("Pátio Velho");
  await check("Pátio Sul");
  await settle();
  onPut = () => saved([yard(YARD_A, "Pátio Norte", true), yard(YARD_B, "Pátio Sul", true)], YARD_A);
  const before = yardReads.length;
  await submit();
  assert.deepEqual(writes, [{ method: "PUT", path: "/authority-units/u-a/yards", body: { yardIds: [YARD_A, YARD_B] } }]);
  assert.ok(yardReads.length > before, "relê depois de gravar");
  await unmount();
});

test("trocar o padrão envia o padrão novo; salvar sem mudar não grava nada", async () => {
  const unmount = await mount();
  await openYards();
  await click("Alterar pátios");
  await submit();
  assert.deepEqual(writes, []);
  await click("Alterar pátios");
  await check("Pátio Sul");
  await settle();
  await type("unit-default-yard", YARD_B);
  onPut = () => saved([yard(YARD_A, "Pátio Norte", true), yard(YARD_B, "Pátio Sul", true)], YARD_B);
  await submit();
  assert.deepEqual(writes[0]!.body, { yardIds: [YARD_A, YARD_B], defaultYardId: YARD_B });
  await unmount();
});

test("sem pátio marcado, ou sem padrão, a tela pede e não grava", async () => {
  const unmount = await mount();
  await openYards();
  await click("Alterar pátios");
  await check("Pátio Norte");
  await submit();
  says("Marque ao menos um pátio.");
  await check("Pátio Norte");
  await check("Pátio Sul");
  await check("Pátio Norte");
  await check("Pátio Norte");
  await type("unit-default-yard", "");
  await submit();
  says("Escolha o pátio padrão.");
  assert.deepEqual(writes, []);
  await unmount();
});

test("pátio desativado vinculado é avisado e sai do envio", async () => {
  const unmount = await mount();
  linked["u-a"] = { defaultYardId: YARD_A, items: [yard(YARD_A, "Pátio Norte", true), yard(YARD_C, "Pátio Velho", true, false)] };
  await openYards();
  says("Pátio Velho (desativado)");
  await click("Alterar pátios");
  says("Ao salvar, sai da unidade por estar desativado: Pátio Velho");
  onPut = () => saved([yard(YARD_A, "Pátio Norte", true)], YARD_A);
  await submit();
  assert.deepEqual(writes[0]!.body, { yardIds: [YARD_A] });
  await unmount();
});

test("a recusa do servidor aparece em português e o formulário continua aberto", async () => {
  const unmount = await mount();
  await openYards();
  await click("Alterar pátios");
  await check("Pátio Sul");
  onPut = () => refusal(422, "authority_unit_yards_invalid");
  await submit();
  says("Um dos pátios escolhidos não está mais disponível.");
  silent("technical message");
  one((el) => el.localName === "form", "formulário");
  await unmount();
});

test("falha de leitura é erro, nunca lista vazia; sem permissão diz acesso não permitido", async () => {
  let unmount = await mount();
  yardReply = () => "offline";
  await openYards();
  says("Pátios não carregados");
  silent("Nenhum pátio vinculado");
  assert.equal(all(named("Alterar pátios")).length, 0);
  yardReply = null;
  await click("Tentar de novo");
  says("Pátios vinculados");
  await unmount();
  unmount = await mount();
  yardReply = () => refusal(403, "org_scope_forbidden");
  await openYards();
  says("Acesso não permitido");
  silent("Nenhum pátio vinculado");
  await unmount();
});

test("a unidade gravada em outro lugar relê os pátios, e a leitura antiga que chega depois é descartada", async () => {
  const unmount = await mount();
  let late!: (answer: Response) => void;
  let reads = 0;
  yardReply = (unitId) => (++reads === 1 ? new Promise<Response>((resolve) => { late = resolve; }) : reply(200, { data: { unitId, ...linked[unitId]! } }));
  await openYards("Órgão A");
  await click("Desativar Órgão A");
  await click("Desativar unidade");
  says("Pátios vinculados");
  await act(async () => late(reply(200, { data: { unitId: "u-a", defaultYardId: YARD_C, items: [yard(YARD_C, "Pátio Atrasado", true)] } })));
  await settle();
  silent("Pátio Atrasado");
  says("Pátio Norte");
  await unmount();
});

test("trocar de unidade descarta a resposta atrasada da anterior", async () => {
  const unmount = await mount();
  let late!: (answer: Response) => void;
  yardReply = (unitId) => (unitId === "u-a" ? new Promise<Response>((resolve) => { late = resolve; }) : reply(200, { data: { unitId, ...linked[unitId]! } }));
  await openYards("Órgão A");
  await openYards("Órgão B");
  await act(async () => late(reply(200, { data: { unitId: "u-a", defaultYardId: YARD_C, items: [yard(YARD_C, "Pátio Atrasado", true)] } })));
  await settle();
  silent("Pátio Atrasado");
  says("Pátio Sul");
  await unmount();
});

test("T-56: o caminho que o menu do servidor publica tem rota na tela, guardada pela leitura e pela organização inteira", async () => {
  const registry = readFileSync(new URL("../../src/modules/navigation/navigation.registry.ts", import.meta.url), "utf8");
  const entry = /id: "patios\.authorityUnitYards",[\s\S]*?path: "([^"]+)"[\s\S]*?requiredPermissions: \[([^\]]*)\]/.exec(registry)!;
  const [, menuPath, menuPermissions] = entry;
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const declared = app.split("<Route").filter((block) => block.includes(`path="${menuPath}"`));
  assert.equal(declared.length, 1, `rotas ${menuPath} no App.tsx`);
  assert.ok(declared[0]!.includes(`<PermissionGuard permissions={[${menuPermissions}]}>`), "o guard da rota é a permissão do menu");
  assert.match(declared[0]!, /<AuthorityUnitYardsPage \/>/);
  assert.match(app, /const AuthorityUnitYardsPage = lazy\(\(\) => import\("\.\/modules\/registry\/authority-units\/pages\/AuthorityUnitsPage"\)\.then\(\(m\) => \(\{ default: m\.AuthorityUnitYardsRoute \}\)\)\);/);

  let unmount = await mount({ page: AuthorityUnitYardsRoute, url: menuPath });
  says("Órgãos e unidades");
  assert.ok(rows().length > 0);
  await unmount();
  unmount = await mount({ page: AuthorityUnitYardsRoute, url: menuPath, whole: false });
  says("Acesso não permitido");
  assert.equal(rows().length, 0);
  await unmount();
});
