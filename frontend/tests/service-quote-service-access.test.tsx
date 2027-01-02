import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// O operador faz orçamento, mas não abre o cadastro de Serviços: o campo obrigatório vinha vazio e calado, e as janelas
// diziam "Serviço não identificado". Telas e provedores reais; só a rede é dublada, com as recusas do servidor.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { OrcamentosPage } = await import("../src/modules/registry/service-quotes/pages/OrcamentosPage");
const { QuoteTab } = await import("../src/modules/work-orders/components/tabs/QuoteTab");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const page = (items: unknown[]) => json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
const refused = () => json(403, { error: { code: "FORBIDDEN", reason: "missing_permission", message: "x" } });
const failed = () => json(500, { error: { code: "X", message: "x" } });

const OPTIONS = "/work-orders/options/services";
const SERVICE = "33333333-3333-4333-8333-333333333331";
const YARD = { id: "22222222-2222-4222-8222-222222222221", name: "Pátio Norte" };
const REBOQUE = { id: SERVICE, name: "Reboque leve", serviceType: "reboque", requiresDestination: true, isVehicleService: true, opensCustody: false };
const CADASTRO = { id: SERVICE, name: "Reboque leve", isActive: true, isVehicleService: true };
const QUOTE = {
  id: "orc-1", number: "ORC-7", workOrderId: null, customerId: null, serviceCatalogId: SERVICE, frozenUnitPrice: 125, frozenCurrency: "BRL",
  quantity: 2, frozenTotal: 250, priceSource: "manual", status: "draft", isActive: true, frozenAt: "2026-12-26T12:00:00.000Z", createdAt: "2026-12-26T12:00:00.000Z",
  vehiclePlate: "ABC1D23", vehicleModel: "Modelo Sintético", vehicleColor: "Branca", ownerName: "Pessoa Sintética", yardId: YARD.id,
  serviceAddress: "Rua da Coleta, 10", destinationAddress: "Rua da Entrega, 20", version: 3, missingFields: [] as string[], createdWorkOrderId: null,
};

const paths: string[] = [];
let sent: { path: string; body: Record<string, unknown> }[] = [];
let quote = QUOTE;
let options: () => Response = () => page([REBOQUE]);
let catalog: (path: string) => Response = refused;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const { pathname: path } = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
  if (init?.method && init.method !== "GET") {
    sent.push({ path, body: JSON.parse(String(init.body)) });
    return json(201, { data: { ...quote, workOrderId: "os-9" } });
  }
  paths.push(path);
  if (path === OPTIONS) return options();
  if (path.startsWith("/service-catalog")) return catalog(path);
  if (path === "/work-orders/options/yards") return json(200, { data: { yards: [YARD] } });
  if (path === "/service-quotes") return page([quote]);
  if (path === "/service-quotes/orc-1") return json(200, { data: quote });
  if (path === "/service-quotes/orc-1/items") return json(200, { data: { items: [], totalAmount: 0, currency: "BRL" } });
  return page([]);
}) as typeof fetch;

const QUOTES = ["service_quotes:read", "service_quotes:create", "service_quotes:update", "service_quotes:approve", "service_catalog:read", "customers:read", "work_orders:read"];
const OPERATOR = [...QUOTES, "work_orders:create"];
const FINANCE = [...QUOTES, "screen:billing_catalog"];

async function onScreen(node: React.ReactNode, run: () => Promise<void>, permissions: readonly string[] = OPERATOR) {
  paths.length = 0;
  sent = [];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, roles: ["operator"], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: [], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
    await settle();
    await run();
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    quote = QUOTE;
    options = () => page([REBOQUE]);
    catalog = refused;
  }
}

const body = () => text(dom.doc.body);
const byId = (id: string) => {
  const found = elements(dom.doc.body, (el) => el.getAttribute("id") === id)[0];
  assert.ok(found, `campo ${id} em: ${body()}`);
  return found;
};
const choices = () => elements(byId("quote-field-service"), (el) => el.localName === "option").map((el) => text(el));
const change = async (id: string, value: string) => {
  await act(async () => (propsOf(byId(id)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
};
const press = async (label: string, within: MiniDomElement = dom.doc.body) => {
  const button = elements(within, (el) => el.localName === "button" && text(el).trim() === label)[0];
  assert.ok(button, `botão ${label} em: ${body()}`);
  await act(async () => (propsOf(button).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: button, currentTarget: button }));
  await settle();
};
const serviceAlert = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "alert" && text(el).includes("serviços"))[0];
const dialog = () => text(elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog")[0]!);
const newQuote = (run: () => Promise<void>, permissions?: readonly string[]) =>
  onScreen(h(OrcamentosPage), async () => {
    await press("Novo orçamento");
    await run();
  }, permissions);

test("Novo orçamento: o operador escolhe o serviço e cria, sem pedir o cadastro", async () => {
  await newQuote(async () => {
    assert.deepEqual(choices(), ["Escolha o serviço", "Reboque leve"]);
    for (const [id, value] of Object.entries({
      "quote-field-service": SERVICE, "quote-field-vehicle-plate": "abc1d23", "quote-field-vehicle-model": "Modelo", "quote-field-vehicle-color": "Branca",
      "quote-field-owner-name": "Pessoa Sintética", "quote-field-service-address": "Rua da Coleta, 10", "quote-field-destination-address": "Rua da Entrega, 20",
    })) await change(id, value);
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.deepEqual(sent.map((call) => [call.path, call.body.service_catalog_id, call.body.price_source]), [["/service-quotes", SERVICE, "tariff"]]);
    assert.ok(!paths.some((path) => path.startsWith("/service-catalog")), "o cadastro não é consultado");
  });
});

test("Novo orçamento: a falha avisa e tenta de novo; recusa e lista vazia têm avisos próprios", async () => {
  options = failed;
  await newQuote(async () => {
    assert.match(text(serviceAlert()!), /Não foi possível carregar os serviços/);
    assert.doesNotMatch(body(), /Nenhum serviço cadastrado/);
    options = () => page([REBOQUE]);
    paths.length = 0;
    await press("Tentar de novo", serviceAlert()!);
    assert.deepEqual(paths, [OPTIONS], "a nova tentativa pede só os serviços");
    assert.deepEqual(choices(), ["Escolha o serviço", "Reboque leve"]);
    assert.equal(serviceAlert(), undefined);
  });
  options = refused;
  await newQuote(async () => {
    assert.match(body(), /Seu perfil não permite escolher serviço\./);
    assert.equal(serviceAlert(), undefined);
  });
  options = () => page([]);
  await newQuote(async () => assert.match(body(), /Nenhum serviço cadastrado\./));
});

test("Novo orçamento: o Financeiro, que não cria OS, continua lendo o cadastro", async () => {
  options = refused;
  catalog = () => page([CADASTRO]);
  await newQuote(async () => {
    assert.deepEqual(choices(), ["Escolha o serviço", "Reboque leve"]);
    assert.ok(!paths.includes(OPTIONS));
  }, FINANCE);
});

const tab = (permissions: string[]) => h(QuoteTab, { workOrderId: "os-1", context: { tenantId: "org-1", permissions }, permissions });

test("Aba Orçamento da OS: aprovar e completar dizem o nome do serviço ao operador", async () => {
  await onScreen(tab(OPERATOR), async () => {
    await press("Analisar");
    assert.match(dialog(), /Reboque leve/);
    assert.doesNotMatch(dialog(), /Serviço não identificado/);
    assert.ok(!paths.some((path) => path.startsWith("/service-catalog")));
  });
  quote = { ...QUOTE, vehicleColor: "", missingFields: ["vehicle_color"] };
  await onScreen(tab(OPERATOR), async () => {
    await press("Completar dados");
    assert.equal(propsOf(byId("quote-field-service")).value, "Reboque leve");
  });
});

test("Aba Orçamento da OS: serviço desativado vem do cadastro para quem o abre", async () => {
  options = () => page([]);
  catalog = (path) => (path === `/service-catalog/${SERVICE}` ? json(200, { data: { ...CADASTRO, isActive: false } }) : page([]));
  await onScreen(tab([...OPERATOR, "screen:billing_catalog"]), async () => {
    await press("Analisar");
    assert.match(dialog(), /Reboque leve/);
  });
});
