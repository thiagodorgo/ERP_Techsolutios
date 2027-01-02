import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// O operador recebia o campo Serviço só com "Sem serviço": a tela pedia o cadastro, que o papel dele não abre, e calava a
// recusa. Os formulários reais com os provedores reais; só a rede é dublada, com a mesma recusa do servidor.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { WorkOrderForm } = await import("../src/modules/work-orders/components/WorkOrderForm");
const { DuplicateWorkOrderModal } = await import("../src/modules/work-orders/components/DuplicateWorkOrderModal");
const { FinancialTab } = await import("../src/modules/work-orders/components/tabs/FinancialTab");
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
const REBOQUE = { id: "s1", name: "Reboque leve", serviceType: "reboque", requiresDestination: true, isVehicleService: true, opensCustody: true };
const CHAVEIRO = { id: "s2", name: "Chaveiro residencial", serviceType: "residencial", requiresDestination: false, isVehicleService: false, opensCustody: false };

const paths: string[] = [];
let options: () => Response = () => page([REBOQUE, CHAVEIRO]);
let catalog: () => Response = refused;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
  paths.push(url.pathname);
  if (url.pathname === OPTIONS) return options();
  if (url.pathname.startsWith("/service-catalog")) return catalog();
  return page([]);
}) as typeof fetch;

const OPERATOR = ["work_orders:create", "service_catalog:read", "work_order_financials:read", "work_order_financials:create"];
const FINANCE = ["service_catalog:read", "work_order_financials:read", "work_order_financials:create"];

async function onScreen(node: React.ReactNode, run: () => Promise<void>, permissions: readonly string[] = OPERATOR) {
  paths.length = 0;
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
    options = () => page([REBOQUE, CHAVEIRO]);
    catalog = refused;
  }
}

const body = () => text(dom.doc.body);
const field = (label: string) => elements(dom.doc.body, (el) => el.localName === "label" && text(el).startsWith(label))[0];
const choices = (label = "Serviço") => elements(field(label)!, (el) => el.localName === "option").map((el) => text(el));
const choose = async (value: string) => {
  const select = elements(field("Serviço")!, (el) => el.localName === "select")[0]!;
  await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
};
const press = async (label: string, within: MiniDomElement = dom.doc.body) => {
  const button = elements(within, (el) => el.localName === "button" && text(el).trim() === label)[0];
  assert.ok(button, `botão ${label}`);
  await act(async () => button.click());
  await settle();
};
const serviceAlert = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "alert" && text(el).includes("serviços"))[0];
const form = () => h(WorkOrderForm, { onCancel: () => {}, onSubmit: async () => {} });

test("Nova OS: o operador escolhe o serviço e o formulário segue o tipo, sem pedir o cadastro", async () => {
  await onScreen(form(), async () => {
    assert.deepEqual(choices(), ["Sem serviço", "Reboque leve", "Chaveiro residencial"]);
    assert.ok(!paths.some((path) => path.startsWith("/service-catalog")), "o cadastro não é consultado");
    assert.match(body(), /É um serviço de veículo\?/);
    await choose("s1");
    assert.match(body(), /Destino do reboque/);
    assert.match(body(), /Modelo do veículo/, "serviço que abre custódia pede os dados do veículo");
    assert.doesNotMatch(body(), /É um serviço de veículo\?/, "o cadastro já diz");
    await choose("s2");
    assert.match(body(), /Detalhes do reparo residencial/);
    assert.doesNotMatch(body(), /Destino do reboque|Placa do veículo/);
  });
});

test("Nova OS: a falha avisa e tenta de novo; recusa e lista vazia têm avisos próprios", async () => {
  options = failed;
  await onScreen(form(), async () => {
    assert.ok(serviceAlert(), "a falha aparece na tela");
    assert.match(text(serviceAlert()!), /Não foi possível carregar os serviços\. Tente de novo\./);
    assert.doesNotMatch(body(), /Nenhum serviço cadastrado/);
    options = () => page([REBOQUE]);
    paths.length = 0;
    await press("Tentar de novo", serviceAlert()!);
    assert.deepEqual(paths, [OPTIONS], "a nova tentativa pede só os serviços");
    assert.deepEqual(choices(), ["Sem serviço", "Reboque leve"]);
    assert.equal(serviceAlert(), undefined);
  });
  options = refused;
  await onScreen(form(), async () => {
    assert.match(body(), /Seu perfil não permite escolher serviço\./);
    assert.equal(serviceAlert(), undefined);
  });
  options = () => page([]);
  await onScreen(form(), async () => assert.match(body(), /Nenhum serviço cadastrado\./));
});

const duplicate = () =>
  h(DuplicateWorkOrderModal, { workOrderId: "os-1", workOrderCode: "OS-000001", serviceCatalogId: "s1", context: { tenantId: "org-1", permissions: OPERATOR }, onClose: () => {} });

test("Duplicar OS: o operador não responde o que o cadastro já diz", async () => {
  await onScreen(duplicate(), async () => {
    assert.doesNotMatch(body(), /É um serviço de veículo\?/);
    assert.match(body(), /Placa do veículo \*/);
    assert.ok(!paths.some((path) => path.startsWith("/service-catalog")));
  });
});

test("Duplicar OS: serviço desativado vem do cadastro para quem o abre; sem acesso, a janela pergunta", async () => {
  options = () => page([CHAVEIRO]);
  catalog = () => json(200, { data: { id: "s1", name: "Reboque leve", isActive: false, isVehicleService: true } });
  await onScreen(duplicate(), async () => assert.doesNotMatch(body(), /É um serviço de veículo\?/));
  options = () => page([CHAVEIRO]);
  await onScreen(duplicate(), async () => assert.match(body(), /É um serviço de veículo\?/));
});

const financial = (permissions: string[]) => h(FinancialTab, { workOrderId: "os-1", context: { tenantId: "org-1", permissions }, permissions });

test("Lançar da tabela: o operador vê os serviços; a falha avisa e tenta de novo", async () => {
  await onScreen(financial(OPERATOR), async () => {
    await press("Lançar da tabela");
    assert.deepEqual(choices(), ["Selecione um serviço…", "Reboque leve", "Chaveiro residencial"]);
  });
  options = failed;
  await onScreen(financial(OPERATOR), async () => {
    await press("Lançar da tabela");
    assert.match(text(serviceAlert()!), /Não foi possível carregar os serviços\. Tente de novo\./);
    options = () => page([REBOQUE]);
    await press("Tentar de novo", serviceAlert()!);
    assert.deepEqual(choices(), ["Selecione um serviço…", "Reboque leve"]);
  });
});

test("Lançar da tabela: o Financeiro, que não cria OS, continua lendo o cadastro", async () => {
  catalog = () => page([{ id: "s1", name: "Reboque leve", isActive: true, custodyProfileId: "p1" }]);
  await onScreen(financial(FINANCE), async () => {
    await press("Lançar da tabela");
    assert.deepEqual(choices(), ["Selecione um serviço…", "Reboque leve"]);
    assert.ok(!paths.includes(OPTIONS));
  }, FINANCE);
});
