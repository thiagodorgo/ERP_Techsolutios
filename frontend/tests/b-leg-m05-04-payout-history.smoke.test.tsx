import assert from "node:assert/strict";
import test from "node:test";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M05-04b / M05-10 (F2) — "Repasse do sistema antigo", só leitura. O grupo abaixo tem valores que não fecham entre si
// de propósito: se a tela somasse ou recalculasse, apareceria outro número.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { LegacyPayoutHistoryContent } = await import("../src/modules/legacy-archive/components/LegacyPayoutHistoryPanel");
const service = await import("../src/modules/legacy-archive/legacy-payout-history.service");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const { useLegacyPayoutHistory } = await import("../src/modules/legacy-archive/useLegacyPayoutHistory");
type Props = import("../src/modules/legacy-archive/components/LegacyPayoutHistoryPanel").LegacyPayoutHistoryContentProps;

const act = React.act;
const h = React.createElement as unknown as (type: unknown, props?: unknown, ...children: unknown[]) => never;
const settle = async (rounds = 10) => { for (let round = 0; round < rounds; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

const part = { status: "Pago", amountCents: 11000, balanceCents: 4651, feeCents: 199, taxCents: 700, municipalTaxCents: 202, issuedAt: "2019-05-02", dueAt: "2019-05-09", paidAt: "2019-05-07" };
const group = {
  id: "11111111-1111-4111-8111-111111111111", processId: null, legacyChargeLabel: "Cobrança 901 / 902", date: "2019-05-07", status: "Pago",
  amountCents: 11000, taxCents: 700, municipalTaxCents: 202, incomplete: false, warning: "Valor histórico; o sistema antigo usava percentual fixo.",
  parts: [{ role: "yard", ...part }, { role: "manager", ...part, balanceCents: 6150, paidAt: null }],
  tenant_id: "org-secreta", accountRef: "conta-opaca-123", payload: { cc_valor: "bruto" },
};
const RAW = { data: [group], meta: { total: 40, nextCursor: "abc" } };
const clean = (value: string) => value.replace(/\u00a0/g, " ");

async function mountNode(node: unknown) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node as never));
  await settle();
  const shown = () => clean(text(container));
  const button = (label: RegExp) => elements(container, (el) => el.localName === "button").find((item) => label.test(`${propsOf(item)["aria-label"] ?? ""} ${text(item)}`)) as MiniDomElement;
  const click = async (item: MiniDomElement) => { await act(async () => item.click()); await settle(); };
  return { container, shown, button, click, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

async function content(change: Partial<Props> = {}) {
  const calls: unknown[][] = [];
  const spy = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
  const props: Props = {
    status: "ready", page: service.adaptLegacyPayoutPage(RAW), stale: false, updatedAt: null, loadingMore: false, filters: {},
    onFilters: spy("filters"), onRetry: spy("retry"), onMore: spy("more"), ...change,
  };
  return { ...(await mountNode(h(MemoryRouter, null, h(LegacyPayoutHistoryContent, props)))), calls };
}

test("T-UI01 / A-07: o par Pátio e Gestor aparece campo a campo, com o aviso, sem recalcular", async () => {
  const view = await content();
  assert.match(view.shown(), /Valor histórico; o sistema antigo usava percentual fixo\./);
  assert.match(view.shown(), /Cobrança 901 \/ 902/);
  await view.click(elements(view.container, (el) => el.getAttribute("data-row-key") === group.id)[0]!);
  // matriz acervo → rótulo → valor exibido
  for (const [label, value] of [["Parte", "Pátio"], ["Parte", "Gestor"], ["Valor", "R$ 110,00"], ["Saldo", "R$ 46,51"], ["Saldo", "R$ 61,50"], ["Tarifa", "R$ 1,99"], ["Impostos", "R$ 7,00"], ["Imposto do município", "R$ 2,02"], ["Emissão", "02/05/2019"], ["Vencimento", "09/05/2019"], ["Pagamento", "07/05/2019"]]) {
    assert.ok(view.shown().includes(label!), label);
    assert.ok(view.shown().includes(value!), `${label}: ${value}`);
  }
  assert.doesNotMatch(view.shown(), /R\$ 220,00|R\$ 108,01/, "a tela não soma as partes");
  assert.equal(elements(view.container, (el) => /pagar|baixar|reenviar|recalcular/i.test(text(el)) && el.localName === "button").length, 0, "nenhuma ação de dinheiro");
  await view.close();
});

test("A-14: nada além da allowlist chega à tela, e resposta fora do contrato é erro", async () => {
  const view = await content();
  await view.click(elements(view.container, (el) => el.getAttribute("data-row-key") === group.id)[0]!);
  assert.doesNotMatch(view.shown(), /org-secreta|conta-opaca|bruto/);
  await view.close();
  const adapted = service.adaptLegacyPayoutPage(RAW);
  assert.doesNotMatch(JSON.stringify(adapted), /org-secreta|conta-opaca|tenant_id|payload/);
  for (const bad of [{ ...RAW, meta: { total: "40", nextCursor: null } }, { data: [{ ...group, amountCents: "11000" }], meta: RAW.meta }, { data: [{ ...group, parts: [{ role: "patio", ...part }] }], meta: RAW.meta }]) {
    assert.throws(() => service.adaptLegacyPayoutPage(bad), service.LegacyPayoutContractError);
  }
});

test("T-UI02: carregando, vazio, erro, sem acesso e desatualizado são saídas distintas", async () => {
  for (const [change, expected] of [
    [{ status: "loading", page: null }, /^(?!.*Nenhum)/],
    [{ status: "empty", page: { groups: [], total: 0, nextCursor: null } }, /Nenhum repasse do sistema antigo/],
    [{ status: "error", page: null }, /Não foi possível carregar o repasse antigo/],
    [{ status: "forbidden", page: null }, /Acesso não permitido/],
    [{ stale: true, updatedAt: "2026-07-20T12:00:00.000Z" }, /Tentar|desatualizad/i],
  ] as const) {
    const view = await content(change as Partial<Props>);
    assert.match(view.shown(), expected);
    if (change.status === "loading") assert.equal(elements(view.container, (el) => el.getAttribute("data-state") === "loading").length, 1);
    await view.close();
  }
});

test("T-UI03: clique, Enter e Espaço alternam um único detalhe e atualizam aria-expanded", async () => {
  const second = { ...group, id: "22222222-2222-4222-8222-222222222222" };
  const view = await content({ page: service.adaptLegacyPayoutPage({ ...RAW, data: [group, second] }) });
  const row = (id: string) => {
    const found = elements(view.container, (item) => item.getAttribute("data-row-key") === id)[0];
    assert.ok(found);
    return found;
  };
  async function press(id: string, key: string) {
    const element = row(id);
    const onKeyDown = propsOf(element).onKeyDown;
    assert.ok(typeof onKeyDown === "function");
    let prevented = false;
    await act(async () => {
      onKeyDown({ key, preventDefault: () => { prevented = true; } });
    });
    assert.equal(prevented, true);
  }
  const expanded = () => [group.id, second.id].map((id) => row(id).getAttribute("aria-expanded"));
  try {
    assert.equal(propsOf(row(group.id)).tabIndex, 0);
    assert.deepEqual(expanded(), ["false", "false"]);
    await view.click(row(group.id));
    assert.deepEqual(expanded(), ["true", "false"]);
    await press(second.id, "Enter");
    assert.deepEqual(expanded(), ["false", "true"]);
    await press(second.id, " ");
    assert.deepEqual(expanded(), ["false", "false"]);
    await press(group.id, " ");
    assert.deepEqual(expanded(), ["true", "false"]);
  } finally {
    await view.close();
  }
});

test("T-UI04: o resumo limpa os filtros, o filtro aparece em cima e sai com um clique", async () => {
  const view = await content({ filters: { from: "2019-01-01", status: "Pago" } });
  assert.match(view.shown(), /De 01\/01\/2019/);
  assert.match(view.shown(), /Situação: Pago/);
  await view.click(view.button(/Repasses gravados/));
  assert.deepEqual(view.calls.at(-1), ["filters", { processId: undefined }]);
  await view.click(view.button(/Carregar mais/));
  assert.deepEqual(view.calls.at(-1), ["more"]);
  await view.close();
});

test("caminho do pedido: filtros, limite e cursor, nunca a organização", () => {
  assert.equal(service.buildLegacyPayoutsPath({ processId: "p1", from: "2019-01-01", to: "2019-02-01", status: "Pago" }, "c1"), "/legacy-archive/payouts?processId=p1&from=2019-01-01&to=2019-02-01&status=Pago&limit=25&cursor=c1");
  assert.equal(service.canReadLegacyPayouts(["legacy_archive:read", "legacy_archive:read_yard"]), false);
  assert.equal(service.canReadLegacyPayouts([...service.LEGACY_PAYOUT_PERMISSIONS]), true);
});

// T-UI05 / T-UI06 — o detalhe do processo, na aba Débitos.
const ID = "00000000-0000-4000-8000-0000000000f1";
async function openDossie(permissions: readonly string[]) {
  const asked: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const menu = fixtureMenuResponse(input);
    if (menu) return menu;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    asked.push(url);
    if (url.startsWith("/legacy-archive/payouts")) return json(RAW);
    if (url === `/impound-processes/${ID}`) return json({ data: { id: ID, vehiclePlate: "TST1A23", vehicleUnidentified: false, status: "IN_CUSTODY", statusLabel: "Em custódia", originAuthority: "Autoridade de teste", enteredAt: "2026-12-20T11:00:00.000Z", yardId: null } });
    return json({ data: [], items: [] });
  }) as typeof fetch;
  const context = { tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Operador de Pátio", permissions, enabledModules: ["patios"], scope: "tenant" };
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, tenant: { id: context.tenantId, name: context.tenantName }, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
  const view = await mountNode(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(VehicleDossieModal, { processId: ID, onClose: () => undefined }))))));
  const tab = view.button(/^ ?Débitos/);
  if (tab) await view.click(tab);
  return { ...view, asked, hasTab: Boolean(tab) };
}

test("T-UI05/06: quem pode ler vê o repasse antigo do processo; quem não pode nem pergunta", async () => {
  const allowed = await openDossie(["impound:read", "screen:patios.processDetail", ...service.LEGACY_PAYOUT_PERMISSIONS]);
  assert.ok(allowed.asked.some((url) => url.startsWith(`/legacy-archive/payouts?processId=${ID}&`)), allowed.asked.join(" "));
  assert.match(allowed.shown(), /Repasse do sistema antigo/);
  assert.match(allowed.shown(), /Cobrança 901 \/ 902/);
  // O repasse antigo tem permissão própria: sem a leitura da cobrança a aba fica, só com ele, sem a guia.
  assert.equal(allowed.hasTab, true);
  assert.doesNotMatch(allowed.shown(), /Guia de débitos/);
  assert.equal(allowed.asked.filter((url) => url.includes("/charges/")).length, 0, allowed.asked.join(" "));
  await allowed.close();
  const charging = await openDossie(["impound:read", "screen:patios.processDetail", "charging:read", "screen:impound_charges", ...service.LEGACY_PAYOUT_PERMISSIONS]);
  assert.ok(charging.asked.some((url) => url.includes("/charges/statement")), charging.asked.join(" "));
  assert.match(charging.shown(), /Guia de débitos|Nenhum encargo|carregar a guia/);
  assert.match(charging.shown(), /Repasse do sistema antigo/);
  await charging.close();
  const denied = await openDossie(["impound:read", ...service.LEGACY_PAYOUT_PERMISSIONS]);
  assert.equal(denied.asked.filter((url) => url.startsWith("/legacy-archive/payouts")).length, 0);
  assert.doesNotMatch(denied.shown(), /Repasse do sistema antigo/);
  assert.equal(denied.hasTab, false, "sem cobrança e sem repasse antigo a aba não existe");
  await denied.close();
});

test("o período do repasse antigo começa recolhido e abre pelo comando Filtrar", async () => {
  const view = await content();
  const dialog = elements(view.container, (item) => item.localName === "dialog")[0];
  try {
    assert.ok(dialog);
    assert.equal(dialog.getAttribute("open"), null);
    let opened = 0;
    Object.assign(dialog, { showModal: () => { opened += 1; } });
    const filter = view.button(/^\s*Filtrar\s*$/);
    assert.ok(filter);
    assert.equal(filter.getAttribute("aria-controls"), dialog.getAttribute("id"));
    await view.click(filter);
    assert.equal(opened, 1);
    assert.equal(elements(dialog, (item) => propsOf(item).type === "date").length, 2);
  } finally {
    await view.close();
  }
});

function pendingPage() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

const payoutResponse = (id = group.id, cursor: string | null = "abc") => new Response(JSON.stringify({
  data: [{ ...group, id }], meta: { total: 3, nextCursor: cursor },
}), { status: 200, headers: { "content-type": "application/json" } });

/** Exercita o hook real com respostas controladas, sem temporizador nem provedor. */
async function historyHook(reply: (path: string) => Promise<Response>) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => reply(String(input))) as typeof fetch;
  dom.storage.clear();
  const context = { tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Financeiro", permissions: [...service.LEGACY_PAYOUT_PERMISSIONS], enabledModules: ["patios"], scope: "tenant" };
  setStoredSessionPermissions({ ...mockSession, tenant: { id: context.tenantId, name: context.tenantName }, user: { ...mockSession.user, roles: [] } }, context.permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
  let current!: ReturnType<typeof useLegacyPayoutHistory>;
  function Probe() {
    current = useLegacyPayoutHistory({}, true);
    return null;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(AuthProvider, null, h(TenantProvider, null, h(Probe)))));
  assert.equal(current.status, "ready");
  return {
    model: () => current,
    close: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      globalThis.fetch = previousFetch;
    },
  };
}

test("CA-05/04b · repetir Carregar mais durante a mesma página consulta e acrescenta uma vez", async () => {
  const next = pendingPage();
  const requests: string[] = [];
  const secondId = "22222222-2222-4222-8222-222222222222";
  const view = await historyHook(async (path) => {
    requests.push(path);
    return path.includes("cursor=") ? next.promise.then((response) => response.clone()) : payoutResponse();
  });
  try {
    await act(async () => {
      const first = view.model().loadMore();
      const repeated = view.model().loadMore();
      next.resolve(payoutResponse(secondId, null));
      await Promise.all([first, repeated]);
    });
    assert.deepEqual(view.model().page?.groups.map(({ id }) => id), [group.id, secondId]);
    assert.equal(requests.filter((path) => path.includes("cursor=")).length, 1);
    assert.equal(view.model().loadingMore, false);
  } finally { await view.close(); }
});

test("CA-05/04b · atualizar invalida a página pendente e impede paginar o retrato anterior", async () => {
  const oldPage = pendingPage(), refreshed = pendingPage(), newPage = pendingPage();
  const requests: string[] = [];
  const freshId = "33333333-3333-4333-8333-333333333333";
  const nextId = "44444444-4444-4444-8444-444444444444";
  let roots = 0, cursors = 0;
  const view = await historyHook(async (path) => {
    requests.push(path);
    if (!path.includes("cursor=")) return roots++ === 0 ? payoutResponse() : refreshed.promise;
    return cursors++ === 0 ? oldPage.promise : newPage.promise;
  });
  try {
    let old!: Promise<void>, refresh!: Promise<void>, more!: Promise<void>;
    await act(async () => { old = view.model().loadMore(); });
    await act(async () => { refresh = view.model().refresh(); });
    await act(async () => { void view.model().loadMore(); });
    assert.equal(requests.filter((path) => path.includes("cursor=")).length, 1, "durante atualização não pede o cursor antigo");
    await act(async () => { refreshed.resolve(payoutResponse(freshId, "novo")); await refresh; });
    await act(async () => { more = view.model().loadMore(); });
    await act(async () => { oldPage.resolve(payoutResponse(group.id, null)); await old; });
    assert.equal(view.model().loadingMore, true, "resposta antiga não encerra o carregamento da página atual");
    assert.deepEqual(view.model().page?.groups.map(({ id }) => id), [freshId]);
    await act(async () => { newPage.resolve(payoutResponse(nextId, null)); await more; });
    assert.deepEqual(view.model().page?.groups.map(({ id }) => id), [freshId, nextId]);
    assert.equal(view.model().loadingMore, false);
  } finally {
    oldPage.resolve(payoutResponse());
    refreshed.resolve(payoutResponse());
    newPage.resolve(payoutResponse());
    await view.close();
  }
});
