import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-CADSEM (F16) · T-54 (CA-F16-1) — o modal do pátio exige conta financeira, município, CEP e fuso ao criar, avisa do
// caixa e não deixa apagar na edição; cada recusa do servidor cai no campo certo; a lista tem o filtro "Falta
// completar"; áreas repetidas são apontadas; o caixa oferece completar o pátio. Dados fictícios.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

type Sent = { readonly method: string; readonly path: string; readonly search: string; readonly body: Record<string, unknown> | null };
let calls: Sent[] = [];
let refuse: { status: number; error: Record<string, unknown> } | null = null;
const sent = () => calls.filter((call) => call.method !== "GET");

const yard = (over: Record<string, unknown> = {}) => ({
  id: "y-1", name: "Pátio Um", address: "Rua X, 1", capacityHint: null, timezone: "America/Sao_Paulo", active: true, createdAt: "", updatedAt: "",
  document: null, legalName: null, tradeName: null, cityIbgeCode: "3550308", street: null, addressNumber: null, addressComplement: null,
  addressNeighborhood: null, addressCity: null, addressState: null, zipCode: "01001000", phone: null, email: null, managerName: null,
  managerDocument: null, policeStationId: null, financialAccountId: "acc-1", bankCode: null, bankAgency: null, bankAgencyDigit: null,
  bankAccount: null, bankAccountDigit: null, bankAccountType: null, latitude: null, longitude: null, branchId: "b-1", yardGroupId: "g-1",
  ...over,
});
const account = (id: string, name: string, isActive = true) => ({ id, name, kind: "cash", currency: "BRL", openingBalance: 0, status: isActive ? "active" : "inactive", isActive });
const page = (items: unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const method = init?.method ?? "GET";
  calls.push({ method, path: url.pathname, search: url.search, body: init?.body ? JSON.parse(String(init.body)) : null });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (method !== "GET") return refuse ? json(refuse.status, { error: { code: "X", message: "texto interno", ...refuse.error } }) : json(200, { data: yard() });
  if (url.pathname === "/financial-accounts") return json(200, page([account("acc-1", "Caixa Um"), account("acc-9", "Caixa Antigo", false)]));
  if (url.pathname === "/branches") return json(200, page([{ id: "b-1", name: "Matriz", kind: "FILIAL", status: "active" }]));
  if (url.pathname === "/yards/y-1") return json(200, { data: yard({ financialAccountId: null }) });
  if (url.pathname === "/yards") {
    const items = url.searchParams.get("missing_complete") ? [yard({ id: "y-2", name: "Pátio Incompleto" })] : [yard(), yard({ id: "y-2", name: "Pátio Incompleto" })];
    return json(200, { data: items, pagination: { limit: 100, offset: 0, total: items.length } });
  }
  if (url.pathname === "/yard-cash-sessions") {
    return json(200, { data: [{ yardId: "y-1", yardName: "Pátio Um", accountName: null, problem: "yard_account_missing", current: null, previous: null, others: [] }] });
  }
  return json(200, { data: [], ...page([]) });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
const { YardAreaFormModal } = await import("../src/modules/patios/yards/components/YardAreaFormModal");
const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");
const { CaixaPatioBloco } = await import("../src/modules/patios/release/cash/CaixaPatioBloco");
const { adaptYardAreasResponse } = await import("../src/modules/patios/yards/yards.adapter");

const h = React.createElement;
const act = (React as unknown as { act: (fn: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

async function mount(element: React.ReactElement, permissions?: readonly string[], appearance?: string) {
  dom.storage.clear();
  if (appearance) dom.storage.set("techsol.aparencia.org-1.user-1", JSON.stringify({ patios: appearance }));
  calls = [];
  refuse = null;
  let tree = element;
  if (permissions) {
    setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
    dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
      tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
    }));
    tree = h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, element))));
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(tree));
  await idle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const context = {};
const modal = (item: ReturnType<typeof yard> | null) =>
  h(YardFormModal, { yard: item as never, context, groups: [{ id: "g-1", name: "Administrativo", active: true, createdAt: "", updatedAt: "" }], onClose: () => undefined, onSaved: () => undefined });
const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byId = (root: MiniDomNode, id: string) => all(root, (el) => el.getAttribute("id") === id)[0]!;
const button = (root: MiniDomNode, label: RegExp) => all(root, (el) => el.localName === "button" && label.test(text(el).trim()))[0];
const invalid = (root: MiniDomNode, id: string) => byId(root, id).getAttribute("aria-invalid") === "true";
const said = (root: MiniDomNode, id: string) => text(byId(root, `${id}-error`));

async function change(root: MiniDomNode, id: string, value: string) {
  await act(async () => (propsOf(byId(root, id)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await idle();
}
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "botão ausente");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
}
async function submit(root: MiniDomNode) {
  const form = all(root, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await idle();
}

const ACC = "yard-field-financial-account";
const IBGE = "yard-field-ibge";
const CEP = "yard-field-zip";
const TZ = "yard-field-timezone";

test("T-54 pátio novo exige conta, município, CEP e fuso e avisa do caixa", async () => {
  const view = await mount(modal(null));
  const root = view.container;
  assert.ok(text(root).includes("Sem conta ativa o pátio não abre caixa"), text(root));
  const options = all(byId(root, ACC), (el) => el.localName === "option").map((el) => text(el));
  assert.deepEqual(options, ["Selecione a conta…", "Caixa Um"], "só conta ativa");

  await change(root, "yard-field-name", "Pátio Central");
  await change(root, "yard-field-address", "Av. Um, 1");
  await change(root, "yard-field-branch", "b-1");
  await change(root, "yard-field-group", "g-1");
  await change(root, TZ, "");
  await submit(root);
  for (const id of [ACC, IBGE, CEP, TZ]) assert.ok(invalid(root, id), id);
  assert.equal(said(root, ACC), "Informe a conta financeira do pátio.");
  assert.equal(said(root, IBGE), "Informe o código IBGE do município.");
  assert.equal(said(root, CEP), "Informe o CEP do pátio.");
  assert.equal(said(root, TZ), "Informe o fuso horário.");
  assert.deepEqual(sent(), [], "nada sai enquanto falta dado");

  await change(root, ACC, "acc-1");
  await change(root, IBGE, "355");
  await change(root, CEP, "0100100");
  await change(root, TZ, "America/Manaus");
  await submit(root);
  assert.equal(said(root, IBGE), "O código IBGE do município tem 7 dígitos.");
  assert.equal(said(root, CEP), "CEP deve ter 8 dígitos.");
  assert.deepEqual(sent(), []);

  await change(root, IBGE, "3550308");
  await change(root, CEP, "01001-000");
  await submit(root);
  assert.equal(sent().length, 1);
  assert.equal(sent()[0]!.method, "POST");
  const body = sent()[0]!.body!;
  assert.deepEqual([body.financialAccountId, body.cityIbgeCode, body.zipCode, body.timezone], ["acc-1", "3550308", "01001-000", "America/Manaus"]);
  await view.unmount();
});

test("na edição não se apaga o que está preenchido; cadastro antigo incompleto salva o resto", async () => {
  const full = await mount(modal(yard()));
  for (const id of [ACC, IBGE, CEP]) await change(full.container, id, "");
  await submit(full.container);
  assert.equal(said(full.container, ACC), "A conta financeira não pode ficar em branco. Escolha outra conta.");
  assert.equal(said(full.container, IBGE), "O município não pode ficar em branco.");
  assert.equal(said(full.container, CEP), "O CEP não pode ficar em branco.");
  assert.deepEqual(sent(), []);
  await full.unmount();

  const old = await mount(modal(yard({ financialAccountId: null, cityIbgeCode: null, zipCode: null })));
  assert.ok(text(old.container).includes("Cadastro incompleto"));
  await change(old.container, "yard-field-phone", "11999990000");
  await submit(old.container);
  assert.deepEqual(sent().map((call) => call.body), [{ phone: "11999990000" }]);
  await old.unmount();
});

test("cada recusa do servidor vira frase no campo certo", async () => {
  const cases = [
    [422, { reason: "yard_incomplete", message: "financial_account_id is required." }, ACC, /Falta preencher um dado obrigatório/],
    [422, { reason: "yard_incomplete", message: "city_ibge_code is required." }, IBGE, /Falta preencher um dado obrigatório/],
    [422, { reason: "yard_incomplete", message: "zip_code is required." }, CEP, /Falta preencher um dado obrigatório/],
    [422, { reason: "yard_incomplete", message: "timezone is required." }, TZ, /Falta preencher um dado obrigatório/],
    [400, { reason: "invalid_city_ibge_code" }, IBGE, /tem 7 dígitos/],
    [400, { reason: "invalid_zip_code" }, CEP, /CEP deve ter 8 dígitos/],
    [400, { reason: "invalid_timezone" }, TZ, /Escolha um fuso horário da lista/],
    [422, { reason: "financial_account_inactive" }, ACC, /Esta conta está inativa/],
    [409, { reason: "yard_account_in_use" }, ACC, /em uso por um caixa aberto/],
  ] as const;
  for (const [status, error, id, phrase] of cases) {
    const view = await mount(modal(yard()));
    refuse = { status, error: { ...error } };
    await change(view.container, "yard-field-phone", "11999990000");
    await submit(view.container);
    assert.ok(invalid(view.container, id), `${error.reason} em ${id}`);
    assert.match(said(view.container, id), phrase);
    assert.ok(!/texto interno|is required|_|Já existe um pátio/.test(text(view.container)), text(view.container));
    await view.unmount();
  }
});

test("a lista tem o filtro Falta completar, com chip que sai num clique, nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"]) {
    const view = await mount(h(PatiosPage), ["yard:read"], appearance);
    const root = view.container;
    const shown = all(root, (el) => el.getAttribute("data-aparencia") !== null).map((el) => el.getAttribute("data-aparencia"));
    assert.deepEqual(shown, [appearance], `aparência ${appearance}`);
    assert.ok(!calls.some((call) => call.search.includes("missing_complete")), "só pede no clique");
    await press(button(root, /^Falta completar/));
    assert.ok(calls.some((call) => call.path === "/yards" && call.search.includes("missing_complete=true")));
    assert.ok(text(root).includes("Filtro: Falta completar"), text(root));
    assert.ok(button(root, /^Falta completar \(1\)$/));
    await press(all(root, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.ok(!text(root).includes("Filtro: Falta completar"));
    await view.unmount();
  }
});

test("áreas de topo repetidas são marcadas e o 409 diz o que fazer", async () => {
  const [repeated] = adaptYardAreasResponse({ data: { items: [{ id: "a-1", yardId: "y-1", name: "Quadra A", kind: "BLOCK", duplicateTopName: true }] } });
  assert.equal(repeated!.duplicateTopName, true);

  const view = await mount(h(YardAreaFormModal, { yardId: "y-1", area: null, areas: [], context, onClose: () => undefined, onSaved: () => undefined }));
  refuse = { status: 409, error: { reason: "duplicate_area" } };
  await change(view.container, "yard-area-field-name", "Quadra A");
  await submit(view.container);
  assert.ok(text(view.container).includes("Já existe uma área de topo com este nome neste pátio. Escolha outro nome."), text(view.container));
  assert.ok(invalid(view.container, "yard-area-field-name"));
  await view.unmount();
});

test("o caixa de um pátio sem conta oferece completar o cadastro dali", async () => {
  const counter = ["impound:read", "charging:settle", "screen:impound_settlement"];
  const without = await mount(h(CaixaPatioBloco), counter);
  assert.equal(button(without.container, /Completar pátio agora/), undefined, "sem permissão de editar, sem atalho");
  await without.unmount();

  const view = await mount(h(CaixaPatioBloco), [...counter, "yard:read", "yard:update"]);
  await press(button(view.container, /Completar pátio agora/));
  assert.ok(calls.some((call) => call.method === "GET" && call.path === "/yards/y-1"));
  assert.ok(byId(view.container, ACC), "o cadastro do pátio abre por cima do caixa");
  await view.unmount();
});
