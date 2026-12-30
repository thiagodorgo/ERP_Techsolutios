// B-PADRAO-ONDAS-WEB 1A — Clientes e Fornecedores no padrão do sistema: cartões que filtram, gráfico que filtra, linha
// sem botão que abre o detalhe com as ações, e os cinco estados. Páginas e hooks reais; a rede é o único dublê.
// Dados sintéticos.

import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ClientesPage } = await import("../src/modules/registry/customers/pages/ClientesPage");
const { FornecedoresPage } = await import("../src/modules/registry/suppliers/pages/FornecedoresPage");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const base = { createdAt: "2026-05-10T12:00:00.000Z" };
const CUSTOMERS = [
  { ...base, id: "c-1", name: "Cliente Um", document: null, phone: "11999990000", email: null, city: "Cidade Azul", state: "SP", isActive: true },
  { ...base, id: "c-2", name: "Cliente Dois", document: "12345678000195", phone: null, email: "dois@example.com", city: "Cidade Verde", state: "PR", isActive: false },
  { ...base, id: "c-3", name: "Cliente Três", document: "52998224725", phone: "11999990001", email: null, city: "Cidade Azul", state: "SP", isActive: true },
];
const SUPPLIERS = [
  { ...base, id: "s-1", name: "Fornecedor Um", document: "12345678000195", phone: "1133330000", email: null, category: "Peças", isWorkshop: false, workshopSpecialties: [], isActive: true },
  { ...base, id: "s-2", name: "Fornecedor Dois", document: null, phone: null, email: null, category: null, isWorkshop: true, workshopSpecialties: ["Funilaria"], isActive: false },
  { ...base, id: "s-3", name: "Fornecedor Três", document: "52998224725", phone: "1133330001", email: null, category: "Pneus", isWorkshop: false, workshopSpecialties: [], isActive: true },
];

type Mode = "ok" | "fail" | "pending" | "empty";
let listMode: Mode = "ok";
let detailFails = false;
let total: number | null = null;
let calls: string[] = [];
let moreCustomers: typeof CUSTOMERS = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  calls.push(`${method} ${path}`);
  const [, resource, id] = path.split("/");
  const rows = resource === "customers" ? [...CUSTOMERS, ...moreCustomers] : resource === "suppliers" ? SUPPLIERS : [];
  if (method !== "GET") return json(200, { data: rows.find((row) => row.id === id) });
  if (id) {
    if (detailFails) return json(500, { error: { code: "X", message: "x" } });
    const found = rows.find((row) => row.id === id);
    return json(200, { data: { ...found, address: "Rua do Teste, 10", zipCode: "01000-000", notes: "Anotação do detalhe" } });
  }
  if (listMode === "pending") return new Promise<Response>(() => undefined);
  if (listMode === "fail") return json(500, { error: { code: "X", message: "x" } });
  const query = url.searchParams;
  const term = query.get("search")?.toLowerCase() ?? "";
  const digits = /^[0-9./-]+$/.test(term) ? term.replace(/\D/g, "") : undefined;
  const filtered = (listMode === "empty" ? [] : rows).filter((row) => {
    if (query.has("id") && query.get("id") !== row.id) return false;
    if (query.has("is_active") && (query.get("is_active") === "true") !== row.isActive) return false;
    if (query.has("without_document") && row.document) return false;
    if (query.has("without_phone") && row.phone) return false;
    if (query.has("city") && query.get("city") !== ("city" in row ? row.city : "")) return false;
    if (query.has("state") && query.get("state") !== ("state" in row ? row.state : "")) return false;
    if (!term) return true;
    return digits !== "" && (row.name.toLowerCase().includes(term) || Boolean(row.document?.includes(digits ?? term)));
  });
  const limit = Number(query.get("limit") ?? 20);
  const offset = Number(query.get("offset") ?? 0);
  const customerRows = filtered.filter((row): row is (typeof CUSTOMERS)[number] => "city" in row);
  const locations = new Map<string, { city: string; state: string; count: number }>();
  for (const { city, state } of customerRows) {
    const key = JSON.stringify([city, state]);
    locations.set(key, { city, state, count: (locations.get(key)?.count ?? 0) + 1 });
  }
  const summary = query.has("summary") ? {
    active: filtered.filter((row) => row.isActive).length,
    inactive: filtered.filter((row) => !row.isActive).length,
    noDocument: filtered.filter((row) => !row.document).length,
    noPhone: filtered.filter((row) => !row.phone).length,
    locations: [...locations.values()],
  } : undefined;
  return json(200, { data: { items: filtered.slice(offset, offset + limit), summary, pagination: { limit, offset, total: total ?? filtered.length } } });
}) as typeof fetch;

const ALL = ["customers:read", "customers:create", "customers:update", "suppliers:read", "suppliers:create", "suppliers:update"];

async function mount(Page: () => React.ReactElement, permissions: readonly string[] = ALL, waitForRequests = true) {
  calls = [];
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "manager", permissions, enabledModules: ["customers", "suppliers"], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  if (waitForRequests) await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const classes = (el: MiniDomElement) => (el.getAttribute("class") ?? "").split(/\s+/);
const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && classes(el).includes("pat-ab-row"));
const rowIds = (root: MiniDomNode) => rows(root).map((row) => row.getAttribute("data-row-key")).sort();
const detail = (root: MiniDomNode) => elements(root, (el) => classes(el).includes("pat-ab-detail-row"))[0];
const byClass = (root: MiniDomNode, name: string) => elements(root, (el) => classes(el).includes(name));
const byAria = (root: MiniDomNode, label: string) => elements(root, (el) => el.getAttribute("aria-label") === label)[0];
const buttonByText = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const state = (root: MiniDomNode, name: string) => elements(root, (el) => el.getAttribute("data-state") === name)[0];
const card = (root: MiniDomNode, label: string) => elements(root, (el) => classes(el).includes("pat-kpi") && text(byClass(el, "pat-kpi__label")[0]!) === label)[0]!;
const cardValue = (root: MiniDomNode, label: string) => text(byClass(card(root, label), "pat-kpi__value")[0]!);
const bar = (root: MiniDomNode, key: string) => elements(root, (el) => el.getAttribute("data-alvo") === key)[0];

async function press(el: MiniDomElement | undefined, what: string, handler = "onClick", extra: Record<string, unknown> = {}) {
  assert.ok(el, `elemento não encontrado: ${what}`);
  const run = propsOf(el)[handler] as ((event: unknown) => void) | undefined;
  assert.equal(typeof run, "function", `${handler} ausente em ${what}`);
  await act(async () => run!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...extra }));
  await settle();
}
const open = (root: MiniDomNode, id: string) => press(rows(root).find((row) => row.getAttribute("data-row-key") === id), `linha ${id}`);

function reset() {
  listMode = "ok";
  detailFails = false;
  total = null;
  moreCustomers = [];
}

type Screen = {
  readonly name: string;
  readonly Page: () => React.ReactElement;
  readonly ids: string[];
  readonly read: string;
  readonly create: string;
  readonly createLabel: string;
  readonly update: string;
  readonly editLabel: string;
  readonly firstCard: string;
  readonly activeIds: string[];
  readonly barKey: string;
  readonly barIds: string[];
  readonly secondCard: [label: string, value: string, ids: string[]];
};

const SCREENS: readonly Screen[] = [
  {
    name: "Clientes", Page: ClientesPage, ids: ["c-1", "c-2", "c-3"], read: "customers:read", create: "customers:create", createLabel: "Novo cliente",
    update: "customers:update", editLabel: "Editar Cliente Um", firstCard: "Ativos", activeIds: ["c-1", "c-3"], barKey: JSON.stringify(["Cidade Verde", "PR"]), barIds: ["c-2"],
    secondCard: ["Sem documento", "1", ["c-1"]],
  },
  {
    name: "Fornecedores", Page: FornecedoresPage, ids: ["s-1", "s-2", "s-3"], read: "suppliers:read", create: "suppliers:create", createLabel: "Novo fornecedor",
    update: "suppliers:update", editLabel: "Editar fornecedor Fornecedor Um", firstCard: "Ativos", activeIds: ["s-1", "s-3"], barKey: "", barIds: ["s-2"],
    secondCard: ["Oficinas", "1", ["s-2"]],
  },
];

for (const screen of SCREENS) {
  test(`${screen.name}: cabeçalho da biblioteca, três andares e linha sem botão que abre por clique e teclado`, async () => {
    reset();
    const page = await mount(screen.Page);
    assert.equal(byClass(page.container, "pat-page-header").length, 1);
    assert.equal(byClass(page.container, "page-heading").length, 0);
    const order = elements(page.container, (el) => classes(el).includes("pat-kpi-row") || classes(el).includes("ui-proportion-bars") || classes(el).includes("pat-ab-table"))
      .map((el) => classes(el).find((name) => ["pat-kpi-row", "ui-proportion-bars", "pat-ab-table"].includes(name)));
    assert.deepEqual(order, ["pat-kpi-row", "ui-proportion-bars", "pat-ab-table"]);
    assert.deepEqual(rowIds(page.container), screen.ids);
    for (const row of rows(page.container)) assert.equal(elements(row, (el) => el.localName === "button").length, 0, "nenhum botão na linha");
    assert.equal(detail(page.container), undefined);
    const first = screen.ids[0]!;
    await open(page.container, first);
    assert.ok(detail(page.container), "clique abre");
    assert.match(text(detail(page.container)!), /Rua do Teste, 10/, "o detalhe lê o cadastro completo");
    assert.match(text(detail(page.container)!), /Anotação do detalhe/);
    const row = () => rows(page.container).find((item) => item.getAttribute("data-row-key") === first);
    await press(row(), "Escape", "onKeyDown", { key: "Escape" });
    assert.equal(detail(page.container), undefined, "Escape fecha");
    for (const key of ["Enter", " "]) {
      await press(row(), key, "onKeyDown", { key });
      assert.ok(detail(page.container), `tecla "${key}" abre`);
      await press(row(), key, "onKeyDown", { key });
    }
    await page.unmount();
  });

  test(`${screen.name}: cartões e gráfico filtram, o chip limpa e clicar de novo tira`, async () => {
    reset();
    const page = await mount(screen.Page);
    assert.equal(propsOf(card(page.container, screen.firstCard))["aria-pressed"], false);
    await press(card(page.container, screen.firstCard), "cartão");
    assert.equal(propsOf(card(page.container, screen.firstCard))["aria-pressed"], true);
    assert.deepEqual(rowIds(page.container), screen.activeIds);
    assert.match(text(byClass(page.container, "pat-filtro-chip")[0]!), /Filtro: Ativos/);
    await press(byAria(page.container, "Limpar filtro"), "limpar");
    assert.deepEqual(rowIds(page.container), screen.ids);
    const [label, value, ids] = screen.secondCard;
    assert.equal(cardValue(page.container, label), value);
    await press(card(page.container, label), "segundo cartão");
    assert.deepEqual(rowIds(page.container), ids);
    await press(card(page.container, label), "segundo cartão de novo");
    assert.deepEqual(rowIds(page.container), screen.ids);
    await press(bar(page.container, screen.barKey), "barra");
    assert.deepEqual(rowIds(page.container), screen.barIds);
    assert.equal(byClass(page.container, "pat-filtro-chip").length, 1);
    await press(bar(page.container, screen.barKey), "barra de novo");
    assert.deepEqual(rowIds(page.container), screen.ids);
    await page.unmount();
  });

  test(`${screen.name}: a contagem distingue a página do total do servidor`, async () => {
    reset();
    total = 250;
    const page = await mount(screen.Page);
    if (screen.name === "Clientes") {
      assert.match(text(page.container), /250 registros/);
      assert.match(text(page.container), /1–3 de 250/);
      assert.doesNotMatch(text(page.container), /nos primeiros/);
    } else {
      assert.match(text(card(page.container, screen.firstCard)), /nos primeiros 3/);
    }
    await page.unmount();
  });

  test(`${screen.name}: carregando, vazio, erro, sem permissão e dados desatualizados`, async () => {
    reset();
    listMode = "pending";
    let page = await mount(screen.Page);
    assert.ok(byClass(page.container, "ui-skeleton").length > 0 || byClass(page.container, "pat-skel").length > 0, "carregando");
    await page.unmount();

    listMode = "empty";
    page = await mount(screen.Page);
    assert.ok(state(page.container, "empty"), "vazio");
    await page.unmount();

    listMode = "fail";
    page = await mount(screen.Page);
    assert.ok(state(page.container, "error"), "erro");
    assert.equal(state(page.container, "empty"), undefined);
    assert.equal(cardValue(page.container, screen.firstCard), "—", "sem dado não vira zero");
    listMode = "ok";
    await press(buttonByText(page.container, "Tentar de novo"), "tentar de novo");
    assert.deepEqual(rowIds(page.container), screen.ids);

    // 2º plano falha com dado na tela: a lista fica, com a faixa.
    listMode = "fail";
    await act(async () => { for (const interval of dom.intervals) interval.fn?.(); });
    await settle();
    assert.ok(state(page.container, "stale"), "dados desatualizados");
    assert.deepEqual(rowIds(page.container), screen.ids);
    assert.equal(state(page.container, "error"), undefined);
    await page.unmount();

    reset();
    page = await mount(screen.Page, ALL.filter((key) => key !== screen.read));
    assert.ok(state(page.container, "forbidden"), "sem permissão");
    assert.equal(rows(page.container).length, 0);
    await page.unmount();
  });

  test(`${screen.name}: ações de antes no detalhe, com a mesma permissão`, async () => {
    reset();
    let page = await mount(screen.Page);
    assert.ok(buttonByText(page.container, screen.createLabel));
    await open(page.container, screen.ids[0]!);
    assert.ok(byAria(detail(page.container)!, screen.editLabel), "editar no detalhe");
    await press(byAria(detail(page.container)!, screen.editLabel), "editar");
    assert.ok(elements(dom.doc.body, (el) => el.localName === "form").length > 0, "abre a janela de edição");
    await page.unmount();

    page = await mount(screen.Page, ALL.filter((key) => key !== screen.create && key !== screen.update));
    assert.equal(buttonByText(page.container, screen.createLabel), undefined);
    await open(page.container, screen.ids[0]!);
    assert.equal(byAria(detail(page.container)!, screen.editLabel), undefined);
    assert.equal(elements(detail(page.container)!, (el) => el.localName === "button").length, 0, "nenhuma ação sem a chave");
    await page.unmount();
  });
}

test("Clientes: desativar e reativar no detalhe chamam o mesmo serviço", async () => {
  reset();
  const page = await mount(ClientesPage);
  await open(page.container, "c-1");
  await press(byAria(detail(page.container)!, "Desativar Cliente Um"), "desativar");
  assert.ok(calls.includes("PATCH /customers/c-1"));
  await open(page.container, "c-2");
  assert.ok(byAria(detail(page.container)!, "Reativar Cliente Dois"));
  await page.unmount();
});

test("Fornecedores: sem o detalhe completo a edição não abre; o selo fica na linha do nome", async () => {
  reset();
  detailFails = true;
  const page = await mount(FornecedoresPage);
  const incomplete = rows(page.container).find((row) => row.getAttribute("data-row-key") === "s-2")!;
  assert.match(text(incomplete), /Falta completar/);
  await open(page.container, "s-2");
  assert.match(text(detail(page.container)!), /documento, contato \(telefone ou e-mail\)/);
  await press(byAria(detail(page.container)!, "Editar fornecedor Fornecedor Dois"), "editar");
  assert.equal(elements(dom.doc.body, (el) => el.localName === "form").length, 0, "a janela não abre");
  assert.match(text(page.container), /Não foi possível abrir a edição/);
  detailFails = false;
  await press(elements(page.container, (el) => el.localName === "button" && text(el).trim() === "Tentar de novo")[0], "tentar de novo");
  assert.ok(elements(dom.doc.body, (el) => el.localName === "form").length > 0, "com o detalhe, abre");
  await page.unmount();
});

// Gravação confirmada + falha ao recarregar a lista: a ação seguinte parte do registro devolvido ao salvar.
async function failingAfterSave(seed: Record<string, unknown>, run: (patches: Record<string, unknown>[], persisted: Record<string, unknown>) => Promise<void>) {
  const listFetch = globalThis.fetch;
  const persisted: Record<string, unknown> = { ...seed };
  const patches: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "PATCH") return listFetch(input, init);
    const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
    patches.push(patch);
    Object.assign(persisted, patch, { updatedAt: `2026-06-0${patches.length}T12:00:00.000Z` });
    listMode = "fail";
    detailFails = true;
    return json(200, { data: persisted });
  }) as typeof fetch;
  try {
    await run(patches, persisted);
  } finally {
    globalThis.fetch = listFetch;
    reset();
  }
}

async function editAndSave(page: { container: MiniDomElement }, editLabel: string, field: string, value: string) {
  await press(byAria(detail(page.container)!, editLabel), editLabel);
  const input = elements(dom.doc.body, (el) => el.getAttribute("id") === field)[0];
  await press(input, field, "onChange", { target: { value } });
  await press(elements(dom.doc.body, (el) => el.localName === "form")[0], "formulário", "onSubmit");
}

test("Clientes: editar e ativar/desativar preservam o que foi salvo mesmo com a lista falhando ao recarregar", async () => {
  reset();
  const page = await mount(ClientesPage);
  await open(page.container, "c-1");
  await failingAfterSave(CUSTOMERS[0]!, async (patches, persisted) => {
    const row = () => rows(page.container).find((item) => item.getAttribute("data-row-key") === "c-1")!;
    await editAndSave(page, "Editar Cliente Um", "customer-field-name", "Cliente Revisado");
    assert.ok(state(page.container, "stale"));
    assert.match(text(row()), /Cliente Revisado/, "a linha mostra o registro salvo");
    await editAndSave(page, "Editar Cliente Revisado", "customer-field-phone", "11888880000");
    assert.equal(persisted.name, "Cliente Revisado");
    assert.deepEqual(patches, [{ name: "Cliente Revisado" }, { phone: "11888880000" }], "o PATCH leva só o que mudou");
    await press(byAria(detail(page.container)!, "Desativar Cliente Revisado"), "desativar");
    await press(byAria(detail(page.container)!, "Reativar Cliente Revisado"), "reativar");
    assert.deepEqual(patches.slice(2), [{ isActive: false }, { isActive: true }]);
    assert.equal(persisted.name, "Cliente Revisado");
    assert.equal(persisted.phone, "11888880000");
  });
  await page.unmount();
});

test("Fornecedores: a linha mostra o registro salvo mesmo com a lista falhando ao recarregar", async () => {
  reset();
  const page = await mount(FornecedoresPage);
  await open(page.container, "s-1");
  await failingAfterSave(SUPPLIERS[0]!, async () => {
    // A edição relê o detalhe antes de abrir: aqui ele responde; a falha da lista continua.
    await press(byAria(detail(page.container)!, "Editar fornecedor Fornecedor Um"), "editar");
    const input = elements(dom.doc.body, (el) => el.getAttribute("id") === "supplier-field-name")[0];
    await press(input, "nome", "onChange", { target: { value: "Fornecedor Revisado" } });
    await press(elements(dom.doc.body, (el) => el.localName === "form")[0], "formulário", "onSubmit");
    assert.ok(state(page.container, "stale"));
    assert.match(text(rows(page.container).find((item) => item.getAttribute("data-row-key") === "s-1")!), /Fornecedor Revisado/);
  });
  await page.unmount();
});

test("T-FPARTESB-CLIENTE-101: a busca lateral abre cliente além da primeira centena", async () => {
  reset();
  const seed = CUSTOMERS[0]!;
  moreCustomers = Array.from({ length: 98 }, (_, index) => ({
    ...seed, id: "extra-" + index,
    name: index === 97 ? "Cliente Fora da Janela" : "Cliente Exemplo " + index,
  }));
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const page = await mount(ClientesPage);
  try {
    assert.ok(!rowIds(page.container).includes("extra-97"));
    const matches = await findPaletteItems("Cliente Fora da Janela");
    assert.deepEqual(matches.map(({ id }) => id), ["extra-97"]);
    await act(async () => matches[0]!.open());
    await settle();
    assert.deepEqual(rowIds(page.container), ["extra-97"]);
    assert.match(text(detail(page.container)!), /Cliente Fora da Janela/);
  } finally {
    await page.unmount();
    reset();
  }
});

test("T-FPARTESBB-BUSCA-PAGINADA: uma letra abre todos os clientes encontrados, com páginas do servidor", async () => {
  reset();
  moreCustomers = Array.from({ length: 25 }, (_, index) => ({
    ...CUSTOMERS[0]!, id: "ana-" + index, name: "Ana Silva",
  }));
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const page = await mount(ClientesPage);
  try {
    await press(card(page.container, "Inativos"), "Inativos");
    for (const query of ["A", "Ana Silva"]) {
      const matches = await findPaletteItems(query);
      assert.ok(matches.some(({ label }) => label === "Ana Silva"), `sugestão esperada para "${query}", recebidas: ${matches.length}`);
      const all = matches.find(({ label }) => label === "Ver todos os 25 clientes");
      assert.ok(all, "a lista completa precisa estar acessível pela busca");
      await act(async () => all.open());
      await settle();
      assert.deepEqual(rowIds(page.container), Array.from({ length: 20 }, (_, index) => "ana-" + index).sort());
      await press(byAria(page.container, "Próxima página"), "Próxima página");
      assert.deepEqual(rowIds(page.container), ["ana-20", "ana-21", "ana-22", "ana-23", "ana-24"]);
    }
  } finally {
    await page.unmount();
    reset();
  }
});

test("T-FPARTESBB-BUSCA-REDE: a sidebar mostra falha de rede e não anuncia busca vazia", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const originalFrame = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.requestAnimationFrame = originalFrame;
    globalThis.cancelAnimationFrame = originalCancel;
  });
  reset();
  const { CommandPalette } = await import("../src/components/command-palette/CommandPalette");
  const page = await mount(() => <><ClientesPage /><CommandPalette open onClose={() => {}} destinations={[]} /></>, ALL, false);
  try {
    const input = byAria(page.container, "Buscar destino");
    assert.ok(input);
    listMode = "fail";
    await act(async () => {
      (propsOf(input).onChange as (event: unknown) => void)({ target: { value: "Ana" } });
    });
    await act(async () => t.mock.timers.tick(200));
    const rendered = text(byClass(page.container, "command-palette")[0]!);
    assert.doesNotMatch(rendered, /Nenhum resultado/);
    assert.match(rendered, /Não foi possível buscar os registros da tela/);
  } finally {
    await page.unmount();
    reset();
  }
});

test("a busca da barra lateral abre o cliente encontrado e descarta a fonte ao sair", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const page = await mount(ClientesPage);
  try {
    await press(card(page.container, "Ativos"), "Ativos");
    assert.deepEqual(rowIds(page.container), ["c-1", "c-3"]);
    assert.deepEqual(await findPaletteItems("/.-"), []);
    const results = await findPaletteItems("12345678000195");
    assert.deepEqual(results.map(({ label }) => label), ["Cliente Dois"]);
    await act(async () => results[0]!.open());
    await settle();
    assert.deepEqual(rowIds(page.container), ["c-2"]);
    assert.match(text(detail(page.container)!), /Anotação do detalhe/);
    assert.equal(elements(page.container, (el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar")).length, 0);
  } finally {
    await page.unmount();
  }
  assert.deepEqual(await findPaletteItems("Cliente Dois"), []);
  const denied = await mount(ClientesPage, []);
  try {
    assert.deepEqual(await findPaletteItems("Cliente Dois"), []);
  } finally {
    await denied.unmount();
  }
});

test("sidebar das ondas: fornecedores abre o resultado sem campo próprio", async () => {
  reset();
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const view = await mount(FornecedoresPage);
  try {
    assert.equal(elements(view.container, (el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar")).length, 0);
    const found = await findPaletteItems("Fornecedor Dois");
    assert.deepEqual(found.map((item) => item.id), ["s-2"]);
    await act(async () => found[0]!.open()); await settle();
    assert.ok(text(detail(view.container)!).includes("Fornecedor Dois"));
    assert.ok(byClass(view.container, "pat-filtro-chip").length > 0);
  } finally { await view.unmount(); }
  const denied = await mount(FornecedoresPage, []);
  try { assert.deepEqual(await findPaletteItems("Fornecedor Dois"), []); }
  finally { await denied.unmount(); }
});
