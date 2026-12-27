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
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  calls.push(`${method} ${path}`);
  const [, resource, id] = path.split("/");
  const rows = resource === "customers" ? CUSTOMERS : resource === "suppliers" ? SUPPLIERS : [];
  if (method !== "GET") return json(200, { data: rows.find((row) => row.id === id) });
  if (id) {
    if (detailFails) return json(500, { error: { code: "X", message: "x" } });
    const found = rows.find((row) => row.id === id);
    return json(200, { data: { ...found, address: "Rua do Teste, 10", zipCode: "01000-000", notes: "Anotação do detalhe" } });
  }
  if (listMode === "pending") return new Promise<Response>(() => undefined);
  if (listMode === "fail") return json(500, { error: { code: "X", message: "x" } });
  const items = listMode === "empty" ? [] : rows;
  return json(200, { data: { items, pagination: { limit: 100, offset: 0, total: total ?? items.length } } });
}) as typeof fetch;

const ALL = ["customers:read", "customers:create", "customers:update", "suppliers:read", "suppliers:create", "suppliers:update"];

async function mount(Page: () => React.ReactElement, permissions: readonly string[] = ALL) {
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
  await settle();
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
    update: "customers:update", editLabel: "Editar Cliente Um", firstCard: "Ativos", activeIds: ["c-1", "c-3"], barKey: "Cidade Verde/PR", barIds: ["c-2"],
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

  test(`${screen.name}: lista cortada diz "nos primeiros N"`, async () => {
    reset();
    total = 250;
    const page = await mount(screen.Page);
    assert.match(text(card(page.container, screen.firstCard)), /nos primeiros 3/);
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
