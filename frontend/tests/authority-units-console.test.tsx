import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M09-02 (02b), T-02B-03 e T-02B-06 — a tela "Órgãos e unidades" MONTADA, com um servidor de mentira que segue os
// contratos de /authority-units e /jurisdiction-profiles. Dados sintéticos.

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
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { AuthorityUnitsPage } = await import("../src/modules/registry/authority-units/pages/AuthorityUnitsPage");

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

let units: Json[] = [];
let profiles: Json[] = [];
let wholeCompany = true;
let reading: "ok" | "offline" | 403 = "ok";
let writes: { method: string; path: string; body: Json }[] = [];
let onWrite: (method: string, path: string, body: Json) => Response | "offline" = () => refusal(500, "x");

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menu = fixtureMenuResponse(input, init?.method);
  if (menu) return menu;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const path = url.pathname;
  if (init?.method === "POST" || init?.method === "PATCH") {
    const body = JSON.parse(String(init.body)) as Json;
    writes.push({ method: init.method, path, body });
    const answer = onWrite(init.method, path, body);
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return answer;
  }
  if (path === "/me") return reply(200, { data: { accessScope: { organizationWide: wholeCompany } } });
  if (path === "/yards") return reply(200, { items: [{ id: NORTH, name: "Pátio Norte", address: "Rua A", active: true }, { id: SOUTH, name: "Pátio Sul", address: "Rua B", active: true }], pagination: { limit: 100, offset: 0, total: 2 } });
  if (path === "/jurisdiction-defaults") return reply(200, { data: profile("x", "x", { scope: url.searchParams.get("scope"), ownerNotifDays: 12 }) });
  if (reading === "offline") throw new TypeError("Failed to fetch");
  if (reading === 403) return refusal(403, "permission_denied");
  if (path === "/authority-units") return reply(200, { data: units });
  if (path === "/jurisdiction-profiles") return reply(200, { items: profiles, pagination: { limit: 100, offset: 0, total: profiles.length } });
  const found = profiles.find((item) => path === `/jurisdiction-profiles/${item.id}`);
  return found ? reply(200, { data: found }) : refusal(404, "not_found");
}) as typeof fetch;

const ALL = ["authority_units:read", "authority_units:create", "authority_units:update", "jurisdiction:read", "jurisdiction:create", "jurisdiction:update", "yard:read", "screen:registry.authorityUnits"];
type Scene = { readonly permissions?: string[]; readonly url?: string; readonly whole?: boolean; readonly units?: Json[]; readonly profiles?: Json[]; readonly reading?: typeof reading };
async function mount(scene: Scene = {}) {
  const permissions = scene.permissions ?? ALL;
  writes = []; ticks = [];
  units = scene.units ?? UNITS(); profiles = scene.profiles ?? []; wholeCompany = scene.whole ?? true; reading = scene.reading ?? "ok";
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-a" }, user: { ...mockSession.user, roles: ["tenant_admin"], permissions } } as never);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[scene.url ?? "/cadastros/orgaos-unidades"]}><AuthProvider><TenantProvider><PermissionProvider><AuthorityUnitsPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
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
const fillUnit = async () => { await type("unit-name", "Delegacia Nova"); await type("unit-parent", "u-a"); await type("unit-yard", SOUTH); };

test("T-02B-03 — a lista segue a hierarquia; cartão, gráfico e busca filtram; a linha abre o detalhe", async () => {
  const unmount = await mount();
  try {
    assert.deepEqual(names(), ["Órgão A", "Delegacia Centro", "Setor de Pátio", "Órgão B"]);
    await openRow("Setor de Pátio");
    for (const phrase of ["Órgão A › Delegacia Centro", "Pátio que atende", "Pátio Norte", "Inativa", "20/12/2026"]) says(phrase);
    await click("Inativas");
    says("Filtro: Inativas");
    assert.deepEqual(names(), ["Setor de Pátio"]);
    await click("Limpar filtro");
    await act(async () => press(one((el) => el.localName === "button" && text(el).startsWith("Órgão2"), "fatia Órgão")));
    assert.deepEqual(names(), ["Órgão A", "Órgão B"]);
    await click("Limpar filtro");
    assert.equal(all((el) => el.localName === "input" && String(el.getAttribute("placeholder")).startsWith("Buscar unidade")).length, 0);
    const results = await findPaletteItems("patio sul");
    assert.deepEqual(results.map((item) => item.id), ["u-b"], "a busca lateral encontra a unidade pelo pátio, sem acento");
    await act(async () => results[0]!.open());
    await settle();
    assert.deepEqual(names(), ["Órgão B"], "busca sem acento e pelo pátio");
  } finally {
    await unmount();
  }
});

test("T-02B-03 — quem não alcança a organização inteira só consulta, mesmo com as permissões de gravar", async () => {
  for (const scene of [{ whole: false }, { permissions: ["authority_units:read", "jurisdiction:read", "yard:read"] }]) {
    const unmount = await mount({ ...scene, profiles: [profile("p-1", "Convênio Um")] });
    assert.equal(all(named("Nova unidade")).length, 0);
    await openRow("Órgão A");
    says("Unidades abaixo");
    for (const label of ["Editar Órgão A", "Desativar Órgão A", "Nova unidade abaixo"]) assert.equal(all(named(label)).length, 0, label);
    await click("Jurisdições");
    assert.equal(all(named("Nova jurisdição")).length, 0);
    await openRow("Convênio Um");
    says("Teto");
    assert.equal(all(named("Editar Convênio Um")).length, 0);
    await unmount();
  }
});

test("T-02B-03 — cadastrar: a recusa vira frase e mantém o formulário; dois cliques gravam uma vez", async () => {
  const unmount = await mount();
  await click("Nova unidade");
  await submit();
  says("Informe o nome."); says("Escolha o pátio que atende.");
  assert.deepEqual(writes, []);
  await fillUnit();
  onWrite = () => refusal(422, "yard_not_available");
  await submit();
  says("Este pátio não está mais disponível. Escolha outro."); silent("technical message");
  assert.ok(all((el) => el.getAttribute("data-state") === "error").length, "a recusa usa o estado de erro padrão");
  assert.equal(propsOf(byId("unit-name")).value, "Delegacia Nova");
  writes = [];
  onWrite = (_method, _path, sent) => {
    const saved = unit("u-new", String(sent.name), String(sent.kind), sent.parent_unit_id as string, { defaultYardId: sent.default_yard_id });
    units = [...units, saved];
    return reply(201, { data: saved });
  };
  await act(async () => { send(); send(); });
  await settle();
  assert.deepEqual(writes, [{ method: "POST", path: "/authority-units", body: { kind: "ORGAO", name: "Delegacia Nova", parent_unit_id: "u-a", default_yard_id: SOUTH } }]);
  assert.deepEqual(names().slice(0, 3), ["Órgão A", "Delegacia Centro", "Setor de Pátio"]);
  assert.ok(names().includes("Delegacia Nova"));
  await unmount();
});

test("T-02B-03 — queda depois de gravar: o novo envio aproveita a unidade gravada e não cria outra", async () => {
  const unmount = await mount();
  await click("Nova unidade");
  await fillUnit();
  onWrite = (_method, _path, sent) => {
    units = [...units, unit("u-new", String(sent.name), String(sent.kind), "u-a", { defaultYardId: SOUTH })];
    return "offline";
  };
  await submit();
  says("O que você preencheu continua aqui"); assert.equal(propsOf(byId("unit-name")).value, "Delegacia Nova");
  reading = "offline";
  await submit();
  assert.equal(writes.length, 1, "sem conseguir reler, não arrisca um segundo cadastro");
  reading = "ok";
  await submit();
  assert.equal(writes.length, 1, "a unidade gravada foi aproveitada");
  assert.equal(names().filter((name) => name === "Delegacia Nova").length, 1);
  await unmount();

  // Queda ANTES de gravar: o novo envio cria de verdade.
  const unmountAgain = await mount();
  await click("Nova unidade");
  await fillUnit();
  onWrite = () => "offline";
  await submit();
  onWrite = (_method, _path, sent) => reply(201, { data: unit("u-new", String(sent.name), "ORGAO", "u-a", { defaultYardId: SOUTH }) });
  await submit();
  assert.equal(writes.length, 2);
  await unmountAgain();
});

test("T-02B-03 — reenvio de unidade nunca edita o cadastro de outra pessoa: para, avisa e deixa decidir", async () => {
  // A outra pessoa gravou no intervalo: mesmo nome com outro pátio, ou o cadastro igual ao da tentativa que a pessoa já mudou.
  for (const scene of [{ otherYard: NORTH, change: null }, { otherYard: SOUTH, change: NORTH }]) {
    const unmount = await mount();
    await click("Nova unidade");
    await fillUnit();
    onWrite = () => "offline";
    await submit();
    units = [...units, unit("u-outra", "Delegacia Nova", "ORGAO", "u-a", { defaultYardId: scene.otherYard })];
    if (scene.change) await type("unit-yard", scene.change);
    onWrite = (_method, _path, sent) => reply(201, { data: unit("u-new", String(sent.name), String(sent.kind), "u-a", { defaultYardId: sent.default_yard_id }) });
    await submit();
    assert.deepEqual(writes.map((write) => write.method), ["POST"], "o reenvio não gravou nada");
    says("Já existe a unidade “Delegacia Nova”"); says("Nada foi gravado agora");
    assert.equal(propsOf(byId("unit-name")).value, "Delegacia Nova", "o formulário continua preenchido");
    assert.equal(names().filter((name) => name === "Delegacia Nova").length, 1, "a lista já mostra o cadastro da outra pessoa");
    // Mudar o formulário desfaz a confirmação; só o botão que diz o que vai fazer cadastra outra.
    await type("unit-kind", "SETOR");
    assert.equal(all(named("Cadastrar assim mesmo")).length, 0);
    await submit();
    assert.equal(writes.length, 1);
    one(named("Cadastrar assim mesmo"), "botão de confirmar");
    await submit();
    assert.deepEqual(writes.map((write) => write.method), ["POST", "POST"]);
    await unmount();
  }
});

test("T-02B-03 — reenvio de jurisdição nunca edita a de outra pessoa; a igual à digitada encerra sem gravar de novo", async () => {
  const start = async () => {
    const unmount = await mount({ url: "/cadastros/orgaos-unidades?visao=jurisdicoes" });
    await click("Nova jurisdição");
    await type("jur-name", "Contrato Dois");
    const every = elements(one((el) => el.localName === "label" && text(el) === "Vale para todos os pátios", "todos os pátios"), (el) => el.localName === "input")[0]!;
    await act(async () => (propsOf(every).onChange as (event: unknown) => void)({ target: { checked: true } }));
    onWrite = () => "offline";
    await submit();
    return unmount;
  };
  const asTyped = () => ({ ...writes[0]!.body, id: "p-2", active: true });

  // Mesmo nome com outro prazo; igual à tentativa, mas a pessoa já mudou o prazo; igual, mas desativada.
  for (const [other, change] of [[{ noticeEdictDay: 44 }, null], [{}, "45"], [{ active: false }, null]] as const) {
    const unmount = await start();
    profiles = [profile("p-2", "Contrato Dois", { ...asTyped(), ...other })];
    if (change) await type("jur-noticeEdictDay", change);
    await submit();
    await submit();
    assert.deepEqual(writes.map((write) => write.method), ["POST"], "nada foi gravado no cadastro da outra pessoa");
    says("Já existe a jurisdição “Contrato Dois”"); says("Nada foi gravado agora");
    assert.equal(propsOf(byId("jur-name")).value, "Contrato Dois");
    assert.deepEqual(names(), ["Contrato Dois"]);
    await unmount();
  }

  const unmount = await start();
  profiles = [profile("p-2", "Contrato Dois", asTyped())];
  await submit();
  assert.equal(writes.length, 1);
  assert.equal(all((el) => el.localName === "form").length, 0, "a janela fechou");
  assert.deepEqual(names(), ["Contrato Dois"]);
  await unmount();

  // Trocou o nome depois da queda: a da tentativa é avisada antes, e só a confirmação cadastra a outra.
  const unmountLast = await start();
  profiles = [profile("p-2", "Contrato Dois", asTyped())];
  await type("jur-name", "Contrato Três");
  await submit();
  assert.equal(writes.length, 1);
  says("Já existe a jurisdição “Contrato Dois”");
  onWrite = (_method, _path, sent) => reply(201, { data: profile("p-3", String(sent.name), sent) });
  one(named("Cadastrar assim mesmo"), "botão de confirmar");
  await submit();
  assert.deepEqual(writes.map((write) => [write.method, write.body.name]), [["POST", "Contrato Dois"], ["POST", "Contrato Três"]]);
  await unmountLast();
});

test("T-02B-03 — editar manda só o que mudou e não oferece como superior a própria unidade nem as de baixo", async () => {
  const unmount = await mount();
  await openRow("Órgão A");
  await click("Editar Órgão A");
  assert.deepEqual(elements(byId("unit-parent"), (el) => el.localName === "option").map(text), ["Nenhuma: fica no topo", "Órgão B"]);
  await type("unit-yard", SOUTH);
  says("Os anteriores continuam no pátio de antes.");
  onWrite = () => { units = units.map((item) => (item.id === "u-a" ? { ...item, defaultYardId: SOUTH } : item)); return reply(200, { data: units.find((item) => item.id === "u-a") }); };
  await submit();
  assert.deepEqual(writes, [{ method: "PATCH", path: "/authority-units/u-a", body: { default_yard_id: SOUTH } }]);
  await unmount();
});

test("T-02B-03 — desativar diz o efeito antes, e reativar volta", async () => {
  const unmount = await mount();
  await openRow("Órgão A");
  await click("Desativar Órgão A");
  says("Ela deixa de ser usada em novas credenciais de autoridade."); says("A unidade logo abaixo dela continua ativa.");
  assert.deepEqual(writes, []);
  onWrite = () => refusal(403, "org_scope_forbidden");
  await click("Desativar unidade");
  says("Só quem tem acesso à organização inteira");
  onWrite = (_method, _path, sent) => { units = units.map((item) => (item.id === "u-a" ? { ...item, isActive: sent.is_active } : item)); return reply(200, { data: units.find((item) => item.id === "u-a") }); };
  await click("Desativar unidade");
  assert.deepEqual(writes.map((write) => write.body), [{ is_active: false }, { is_active: false }]);
  await click("Reativar Órgão A");
  await click("Reativar unidade");
  assert.deepEqual(writes[2]!.body, { is_active: true });
  await unmount();
});

test("T-02B-03 — jurisdições: cadastro completo, edição só do que mudou e nome repetido em português", async () => {
  const unmount = await mount({ url: "/cadastros/orgaos-unidades?visao=jurisdicoes", profiles: [profile("p-1", "Convênio Um", { appliesToAllYards: false, yardIds: [NORTH] })] });
  assert.deepEqual(names(), ["Convênio Um"]);
  await click("Nova jurisdição");
  await submit();
  says("Nome é obrigatório."); says("Marque ao menos um pátio");
  await type("jur-name", "Contrato Dois");
  await type("jur-scope", "PRIVATE_CONTRACT");
  await settle();
  assert.equal(propsOf(byId("jur-ownerNotifDays")).value, "12", "os prazos vêm do servidor");
  const pick = elements(one((el) => el.localName === "label" && text(el) === "Pátio Sul", "Pátio Sul"), (el) => el.localName === "input")[0]!;
  await act(async () => (propsOf(pick).onChange as (event: unknown) => void)({ target: { checked: true } }));
  await type("jur-requirement", "Nota de arrematação");
  await click("Incluir o documento");
  onWrite = () => refusal(409, "duplicate_name");
  await submit();
  says("Já existe uma jurisdição com este nome.");
  onWrite = (_method, _path, sent) => { profiles = [...profiles, profile("p-2", String(sent.name), sent)]; return reply(201, { data: profiles[1] }); };
  await submit();
  const created = writes[1]!.body;
  assert.equal(created.name, "Contrato Dois"); assert.equal(created.scope, "PRIVATE_CONTRACT"); assert.equal(created.appliesToAllYards, false);
  assert.deepEqual(created.yardIds, [SOUTH]); assert.deepEqual(created.releaseRequirements, [{ code: "NOTA_DE_ARREMATACAO", label: "Nota de arrematação", required: true }]);

  writes = [];
  await openRow("Convênio Um");
  await click("Editar Convênio Um");
  assert.equal(propsOf(byId("jur-name")).disabled, true);
  await type("jur-noticeEdictDay", "45");
  onWrite = (_method, _path, sent) => { profiles = profiles.map((item) => (item.id === "p-1" ? { ...item, ...sent } : item)); return reply(200, { data: profiles[0] }); };
  await submit();
  assert.deepEqual(writes, [{ method: "PATCH", path: "/jurisdiction-profiles/p-1", body: { noticeEdictDay: 45 } }]);
  says("45");
  await unmount();
});

test("T-02B-06 — cada visão só aparece com a leitura dela", async () => {
  const unmount = await mount({ permissions: ["jurisdiction:read"], url: "/cadastros/orgaos-unidades?visao=unidades", profiles: [profile("p-1", "Convênio Um")] });
  assert.equal(all((el) => el.getAttribute("role") === "tab").length, 0);
  assert.deepEqual(names(), ["Convênio Um"], "sem a leitura das unidades, o endereço não abre a visão delas");
  await unmount();
  const unmountNone = await mount({ permissions: [] });
  says("Acesso não permitido");
  await unmountNone();
});

test("T-02B-06 — vazio, erro com nova tentativa, desatualizado e acesso retirado", async () => {
  let unmount = await mount({ units: [] });
  says("Nenhuma unidade cadastrada");
  await unmount();

  unmount = await mount({ reading: "offline" });
  says("Não foi possível carregar a lista"); silent("Nenhuma unidade cadastrada");
  reading = "ok";
  await click("Tentar de novo");
  assert.equal(names().length, 4);

  // A atualização de fundo falha: os dados ficam, com aviso. Quando o servidor nega, tudo sai da tela.
  await openRow("Órgão A");
  await click("Editar Órgão A");
  reading = "offline";
  await act(async () => ticks.forEach((tick) => tick())); await settle();
  says("Dados desatualizados"); assert.equal(names().length, 4);
  reading = 403;
  await act(async () => ticks.forEach((tick) => tick())); await settle();
  says("Acesso não permitido"); silent("Órgão A"); silent("Dados desatualizados");
  assert.equal(all((el) => el.localName === "form").length, 0, "a janela aberta também fecha");
  await unmount();

  unmount = await mount({ reading: 403 });
  says("Acesso não permitido"); silent("Tentar de novo");
  await unmount();
});

test("06e: indicadores de tipo e pátio filtram unidades e detalhe renderiza em paisagem (.pat-ab-detail-grid--2)", async () => {
  const unmount = await mount();
  try {
    says("Unidades por tipo");
    says("Pátios com mais unidades");
    await openRow("Delegacia Centro");
    const grid = one((el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-grid--2"), "detalhe em paisagem 2 colunas");
    const cols = elements(grid, (el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-col"));
    assert.equal(cols.length, 2, "detalhe renderizado em duas colunas (paisagem)");
    assert.match(text(cols[0]!), /Pátio que atende/);
    assert.match(text(cols[1]!), /Situação/);

    // Clicar no indicador de pátio Norte filtra apenas unidades desse pátio (excluindo Órgão B que atende Pátio Sul)
    await act(async () => press(one((el) => el.localName === "button" && /^Pátio Norte/.test(text(el).trim()), "barra Pátio Norte")));
    await settle();
    assert.equal(names().includes("Órgão B"), false, "filtro por pátio exclui Pátio Sul");
    assert.equal(names().includes("Órgão A"), true);
    await click("Limpar filtro");
    assert.equal(names().includes("Órgão B"), true);
  } finally {
    await unmount();
  }
});
