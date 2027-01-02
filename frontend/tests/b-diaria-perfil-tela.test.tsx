import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-DIARIA-SERVICO-DO-PERFIL, T-20 (F2) — campo, recusa, aviso e Completar nas duas telas, com um servidor de mentira que
// segue o contrato de §3.3 do plano. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
(dom.win as unknown as { setInterval: unknown }).setInterval = () => 0;
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, []); });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthorityUnitsPage } = await import("../src/modules/registry/authority-units/pages/AuthorityUnitsPage");
const { PerfisPage } = await import("../src/modules/patios/profiles/pages/PerfisPage");
const { ServicosPage } = await import("../src/modules/registry/service-catalog/pages/ServicosPage");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { releaseActionErrorMessage } = await import("../src/modules/patios/release/release.adapter");
const { GuiaDebitos } = await import("../src/modules/patios/charges/components/GuiaDebitos");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { createWarningText } = await import("../src/modules/patios/processes/processes.adapter");

type Json = Record<string, unknown>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

const DAILY = { id: "s-1", name: "Diária de pátio" };
const OTHER = { id: "s-2", name: "Diária coberta" };
const profile = (id: string, name: string, extra: Json = {}): Json => ({
  id, name, scope: "PUBLIC_AGREEMENT", appliesToAllYards: true, yardIds: [], ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60, auctionEdictBusinessDays: 15,
  dailyModel: "ROLLING_24H", dailyCap: "SIX_MONTHS", dailyDateMidnightRule: false, dailyDateOvernightRule: false, entryCompositionRequired: false, releaseRequirements: [],
  notes: null, active: true, createdAt: "2026-12-20T15:00:00.000Z", updatedAt: "2026-12-21T15:00:00.000Z",
  dailyServiceCatalogId: DAILY.id, dailyServiceName: DAILY.name, dailyServiceMissing: false, ...extra,
});
const MISSING = { dailyServiceCatalogId: null, dailyServiceName: null, dailyServiceMissing: true };
const GAPS = { dailyCoverageGaps: [{ branchId: "b-1", branchName: "Filial Norte", vehicleCategory: "MOTORCYCLE" }, { branchId: "b-1", branchName: "Filial Norte", vehicleCategory: null }] };
const PROFILES = () => [profile("p-ok", "Convênio Certo"), profile("p-sem", "Convênio Antigo", MISSING), profile("p-gap", "Convênio Parcial", GAPS)];

const PROCESS = { id: "550e8400-e29b-41d4-a716-446655440000", vehiclePlate: "TST0A00", vehicleUnidentified: false, yardId: "yard-1", profileId: "p-sem", status: "ACTIVE_CUSTODY", statusLabel: "Em custódia", enteredAt: "2026-12-19T10:00:00.000Z", frozenAt: null, originAuthority: "Órgão de Exemplo", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" };
const RELEASE = {
  id: "rel-1", processId: PROCESS.id, kind: "STANDARD", status: "AUTHORIZED", authorityApprovedAt: "2026-12-20T12:00:00.000Z", authorityReference: "OF-1", recipientName: "Pessoa Um", recipientPartyId: "party-1",
  recipientDocument: "***001", recipientRelationship: "OWNER", invoiceRecipientRole: "OWNER", transportMode: "CONVENIADO", carrierPlate: null, recipientPhone: "(81) 90000-0000", recipientStreet: "Rua Exemplo",
  recipientPostalCode: "50000-000", recipientNumber: "1", recipientNeighborhood: "Centro", recipientCity: "Cidade", recipientState: "UF", releasedAt: null, repairDeadline: null, settledTotal: "0.00",
  createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const statement = (extra: Json = {}) => ({ processId: PROCESS.id, currency: "BRL", lines: [], subtotals: [], total: "0.00", balance: "0.00", paidTotal: "0.00", cap: null, asOf: "2026-12-22T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0, ...extra });

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string, details?: unknown) => reply(status, { error: { code: "X", reason, message: "technical message", details } });

let profiles: Json[] = [];
let whole = true;
let options: Json[] | "erro" = [DAILY];
let writes: { method: string; path: string; body: Json }[] = [];
let onWrite: (path: string, sent: Json) => Response = () => refusal(500, "x");
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const path = url.pathname;
  if (init?.method && init.method !== "GET") {
    const body = JSON.parse(String(init.body ?? "{}")) as Json;
    writes.push({ method: init.method, path, body });
    return onWrite(path, body);
  }
  if (path === "/me") return reply(200, { data: { accessScope: { organizationWide: whole } } });
  if (path === "/yards") return reply(200, { items: [{ id: "y-1", name: "Pátio Norte", address: "Rua A", active: true }], pagination: { limit: 100, offset: 0, total: 1 } });
  if (path === "/authority-units") return reply(200, { data: [] });
  if (path === "/jurisdiction-defaults") {
    if (options === "erro") return refusal(503, "x");
    return reply(200, { data: { ...profile("x", "x"), scope: url.searchParams.get("scope"), dailyServiceOptions: options, suggestedDailyServiceId: options.length === 1 ? options[0]!.id : null } });
  }
  if (path === "/jurisdiction-profiles") return reply(200, { items: profiles, pagination: { limit: 100, offset: 0, total: profiles.length } });
  if (path === "/service-catalog") {
    const item = { ...DAILY, category: null, serviceType: "patio", pricingMode: null, isVehicleService: null, basePrice: null, status: "active", isActive: true, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
    return reply(200, { items: [item], data: [item], pagination: { limit: 100, offset: 0, total: 1 } });
  }
  if (path.endsWith("/release")) return reply(200, { data: RELEASE, checks: [] });
  if (path.endsWith("/legacy-billed-period")) return reply(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
  const found = profiles.find((item) => path === `/jurisdiction-profiles/${item.id}`);
  return found ? reply(200, { data: found }) : reply(200, { data: [], items: [] });
}) as typeof fetch;

const REGISTRY = ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update", "yard:read", "screen:registry.authorityUnits"];
const CATALOG = ["service_catalog:read", "service_catalog:create", "service_catalog:update", "tariffs:read", "tariffs:create", "screen:billing_catalog"];

async function mount(node: React.ReactNode, permissions: string[], url = "/") {
  writes = [];
  // Um caso que falhou no meio não deixa a tela dele para o seguinte.
  for (const left of [...dom.doc.body.childNodes]) dom.doc.body.removeChild(left);
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-a" }, user: { ...mockSession.user, roles: [], permissions } } as never);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))); });
  await settle();
  return async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
}

const all = (match: (el: MiniDomElement) => boolean) => elements(dom.doc.body as MiniDomElement, match);
const page = () => text(dom.doc.body as MiniDomElement);
const says = (phrase: string) => assert.ok(page().includes(phrase), `esperava "${phrase}" em: ${page()}`);
const silent = (phrase: string) => assert.ok(!page().includes(phrase), `"${phrase}" não devia aparecer em: ${page()}`);
const buttons = (label: string) => all((el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label));
const click = async (label: string) => {
  const [found] = buttons(label);
  assert.ok(found, `botão ${label} em: ${page()}`);
  await act(async () => (propsOf(found).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: found, currentTarget: found }));
  await settle();
};
const field = (id: string) => { const [found] = all((el) => el.getAttribute("id") === id); assert.ok(found, `${id} em: ${page()}`); return found; };
const type = async (id: string, value: string) => {
  await act(async () => (propsOf(field(id)).onChange as (event: unknown) => void)({ target: { value, checked: true }, currentTarget: { value, checked: true } }));
  await settle();
};
const choices = (id: string) => elements(field(id), (el) => el.localName === "option").map((el) => text(el).trim());
const submit = async () => {
  const form = all((el) => el.localName === "form").at(-1)!;
  await act(async () => void (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const links = () => all((el) => el.localName === "a").map((el) => String(el.getAttribute("href")));

// As duas telas do mesmo cadastro.
const SCREENS = [
  { title: "Perfis Normativos", node: () => h(PerfisPage), url: "/", create: "Novo perfil", name: "perfil-field-name", scope: "perfil-field-scope", yards: "perfil-field-all-yards", service: "perfil-field-daily-service", complete: "Completar o perfil Convênio Antigo" },
  { title: "Jurisdições", node: () => h(AuthorityUnitsPage), url: "/cadastros/orgaos-unidades?visao=jurisdicoes", create: "Nova jurisdição", name: "jur-name", scope: "jur-scope", yards: null, service: "jur-daily-service", complete: "Completar Convênio Antigo" },
] as const;
type Screen = (typeof SCREENS)[number];
const allYards = async (screen: Screen) => {
  const box = screen.yards ? field(screen.yards) : all((el) => el.localName === "label" && text(el).includes("Vale para todos os pátios")).flatMap((el) => elements(el, (inner) => inner.localName === "input"))[0]!;
  await act(async () => (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: true }, currentTarget: { checked: true } }));
  await settle();
};
const openRow = async (name: string) => {
  const row = all((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function").find((el) => text(el).includes(name));
  if (!row) return;
  await act(async () => (propsOf(row).onClick as (event: unknown) => void)({ target: row, currentTarget: row, preventDefault() {}, stopPropagation() {} }));
  await settle();
};

for (const screen of SCREENS) {
  test(`T-20 ${screen.title}: um serviço já vem escolhido; vários pedem escolha; nenhum diz o que falta e leva até lá`, async () => {
    profiles = [];
    options = [DAILY];
    onWrite = (_path, sent) => reply(201, { data: profile("p-novo", String(sent.name)) });
    let unmount = await mount(screen.node(), [...REGISTRY, ...CATALOG], screen.url);
    await click(screen.create);
    assert.equal(propsOf(field(screen.service)).value, DAILY.id, "um só: já vem escolhido");
    await type(screen.name, "Convênio Novo");
    await allYards(screen);
    await submit();
    assert.equal(writes[0]?.body.dailyServiceCatalogId, DAILY.id);
    await unmount();

    options = [DAILY, OTHER];
    unmount = await mount(screen.node(), REGISTRY, screen.url);
    await click(screen.create);
    assert.deepEqual(choices(screen.service), ["Escolha o serviço", DAILY.name, OTHER.name]);
    await type(screen.name, "Convênio Novo");
    await allYards(screen);
    await submit();
    says("Escolha o serviço de diária deste perfil.");
    assert.deepEqual(writes, []);
    await type(screen.service, OTHER.id);
    silent("Escolha o serviço de diária deste perfil.");
    // O que servia mudou com a janela aberta: a recusa fica no campo e o preenchido não se perde.
    onWrite = () => refusal(422, "daily_service_invalid");
    await submit();
    assert.equal(writes[0]?.body.dailyServiceCatalogId, OTHER.id);
    says("Este serviço não pode cobrar a diária");
    silent("technical message");
    assert.equal(propsOf(field(screen.name)).value, "Convênio Novo");
    // Trocar a natureza descarta a escolha: os serviços são outros.
    await type(screen.scope, "PRIVATE_CONTRACT");
    assert.equal(propsOf(field(screen.service)).value, "");
    await unmount();

    options = [];
    for (const allowed of [true, false]) {
      unmount = await mount(screen.node(), allowed ? [...REGISTRY, ...CATALOG] : REGISTRY, screen.url);
      await click(screen.create);
      says("Falta um serviço ativo com tarifa por diária");
      assert.equal(links().includes("/cadastros/servicos") && links().includes("/cadastros/tarifas"), allowed, "leva só quem pode");
      assert.equal(page().includes("Peça a quem cuida dos cadastros."), !allowed);
      await type(screen.name, "Convênio Novo");
      await allYards(screen);
      await submit();
      says("Cadastre um serviço com tarifa por diária antes de salvar o perfil.");
      assert.deepEqual(writes, []);
      await unmount();
    }
  });

  test(`T-20 ${screen.title}: a consulta que falha aparece como falha, nunca como falta de cadastro`, async () => {
    profiles = [];
    options = "erro";
    const unmount = await mount(screen.node(), REGISTRY, screen.url);
    await click(screen.create);
    says("Não foi possível consultar os serviços de diária.");
    silent("Falta um serviço ativo");
    options = [DAILY];
    await click("Buscar de novo");
    assert.equal(propsOf(field(screen.service)).value, DAILY.id);
    await unmount();
  });

  test(`T-20 ${screen.title}: o aviso filtra a lista e Completar grava só o serviço`, async () => {
    profiles = PROFILES();
    options = [DAILY];
    const unmount = await mount(screen.node(), [...REGISTRY, ...CATALOG], screen.url);
    says("1 perfil sem serviço de diária");
    says("As diárias não são lançadas e nenhum carro sai.");
    says("Convênio Parcial: Filial Norte (motos, veículo sem categoria)");
    assert.ok(links().includes("/cadastros/tarifas"));
    await click("Ver o perfil");
    says("Convênio Antigo");
    silent("Convênio Certo");
    await openRow("Convênio Antigo");
    await click(screen.complete);
    assert.equal(propsOf(field(screen.service)).value, DAILY.id);
    onWrite = () => refusal(422, "daily_service_required");
    await submit();
    says("Escolha o serviço de diária deste perfil.");
    assert.deepEqual(writes, [{ method: "PATCH", path: "/jurisdiction-profiles/p-sem", body: { dailyServiceCatalogId: DAILY.id } }]);
    await unmount();
  });

  test(`T-20 ${screen.title}: sem alterar, ou sem alcançar a organização inteira, ninguém vê Completar`, async () => {
    profiles = PROFILES();
    for (const scene of [{ permissions: ["jurisdiction:read", "yard:read", "screen:registry.authorityUnits"], whole: true }, { permissions: REGISTRY, whole: false }]) {
      whole = scene.whole;
      const unmount = await mount(screen.node(), scene.permissions, screen.url);
      says("1 perfil sem serviço de diária");
      says("Peça a quem cuida dos cadastros.");
      await openRow("Convênio Antigo");
      assert.equal(buttons(screen.complete).length, 0, "Completar escondido");
      await unmount();
    }
    whole = true;
  });
}

test("T-20 edição: só desativar passa sem serviço; serviço que deixou de servir continua à vista", async () => {
  profiles = [profile("p-sem", "Convênio Antigo", MISSING)];
  options = [];
  onWrite = () => reply(200, { data: profile("p-sem", "Convênio Antigo", { active: false }) });
  let unmount = await mount(h(PerfisPage), REGISTRY);
  await openRow("Convênio Antigo");
  await click("Completar o perfil Convênio Antigo");
  const status = all((el) => el.localName === "input" && propsOf(el).type === "checkbox" && propsOf(el).checked === true).at(-1)!;
  await act(async () => (propsOf(status).onChange as (event: unknown) => void)({ target: { checked: false }, currentTarget: { checked: false } }));
  await submit();
  assert.deepEqual(writes.map((write) => write.body), [{ active: false }]);
  await unmount();

  profiles = [profile("p-ok", "Convênio Certo")];
  options = [OTHER];
  unmount = await mount(h(PerfisPage), REGISTRY);
  await openRow("Convênio Certo");
  await click("Editar o perfil Convênio Certo");
  assert.deepEqual(choices("perfil-field-daily-service"), [OTHER.name, `${DAILY.name} (inativo ou sem preço)`]);
  assert.equal(propsOf(field("perfil-field-daily-service")).value, DAILY.id, "nada é trocado sozinho");
  await unmount();
});

test("T-20 serviço em uso: a recusa ao desativar cita os perfis, inclusive inativos, e o caminho", async () => {
  onWrite = () => refusal(409, "service_used_as_daily", { profiles: [{ id: "p-1", name: "Convênio Um", active: true }, { id: "p-2", name: "Convênio Dois", active: false }] });
  const unmount = await mount(h(ServicosPage), [...CATALOG, "jurisdiction:read"]);
  await openRow(DAILY.name);
  await click(`Desativar ${DAILY.name}`);
  if (buttons("Desativar").length) await click("Desativar");
  says("Este serviço cobra a diária destes perfis: Convênio Um, Convênio Dois (inativo). Troque antes o serviço de diária em cada perfil");
  silent("Tente novamente");
  assert.ok(links().includes("/patios/perfis"));
  await unmount();
});

test("T-20 saída recusada: com projectionBlockedBy diz o cadastro a completar; sem extrato cita os dois", async () => {
  onWrite = () => refusal(409, "release_daily_charges_unpostable");
  const cases: [string | null, string][] = [
    ["no_daily_service", "o perfil do convênio está sem serviço de diária"],
    ["legacy_billed_period_unconfirmed", "falta conferir o período já cobrado no sistema antigo"],
    [null, "Confira o serviço de diária no perfil do convênio e a tarifa por diária desse serviço na data de entrada do veículo."],
  ];
  for (const [blockedBy, phrase] of cases) {
    const loaded = adaptStatement({ data: statement(blockedBy ? { projectionBlocked: "no_current_tariff", projectionBlockedBy: blockedBy } : {}) });
    const props = { process: { ...PROCESS, status: "RELEASE_IN_PROGRESS" }, statement: loaded, context: {}, onDone: () => undefined };
    const unmount = await mount(h(LiberacaoPanel as unknown as React.FC<Json>, props), ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "screen:impound_charges", "parties:read_personal"]);
    await click("Concluir liberação");
    await click("Confirmar saída");
    says(phrase);
    await unmount();
  }
  // Sem extrato nenhum carregado, a frase é a que cita os dois cadastros.
  assert.ok(releaseActionErrorMessage("release_daily_charges_unpostable", 409).includes(cases[2]![1]));
});

test("T-20 extrato e entrada: falta de serviço não é chamada de falta de tarifa", () => {
  assert.match(createWarningText([{ code: "NO_DAILY_SERVICE", message: "x" }]).title, /sem serviço de diária/);
  assert.match(createWarningText([{ code: "NO_CURRENT_TARIFF", message: "x" }]).title, /sem tarifa vigente/);
  const debts = (blockedBy: string | null) => renderToString(h(GuiaDebitos, { statement: adaptStatement({ data: statement({ projectionBlocked: "no_current_tariff", projectionBlockedBy: blockedBy }) }), loading: false, error: null, denied: false, canCreate: false, onRetry() {}, onLaunch() {} }));
  assert.match(debts("no_daily_service"), /O perfil do convênio está sem serviço de diária\. Nada foi gravado\./);
  assert.match(debts(null), /Não há tarifa vigente para projetar as diárias\. Nada foi gravado\./);
});
