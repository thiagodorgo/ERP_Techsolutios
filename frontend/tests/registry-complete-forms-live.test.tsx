import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import type { ServiceItem } from "../src/modules/registry/service-catalog/service-catalog.types";
import type { TariffItem } from "../src/modules/registry/tariffs/tariffs.types";

// Serviço e tarifa nascem completos pela tela: sem resposta calada, campo que falta é apontado em português.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { ServiceFormModal } = await import("../src/modules/registry/service-catalog/components/ServiceFormModal");
const { TariffFormModal } = await import("../src/modules/registry/tariffs/components/TariffFormModal");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;
const context = { token: "test-token", tenantId: "tenant-test" };

const legacyService: ServiceItem = {
  id: "service-1", name: "Guincho", description: null, category: null, serviceType: null,
  requiresDestination: false, estimatedDurationMinutes: null, basePrice: null, pricingMode: null, isVehicleService: null,
  custodyProfileId: null, custodyProfileName: null, status: "active", isActive: true,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};
const fixedService: ServiceItem = { ...legacyService, category: "Remoção", serviceType: "reboque", basePrice: 150, pricingMode: "fixed", isVehicleService: true };

const legacyTariff: TariffItem = {
  id: "tariff-1", name: null, priceTableId: "pt1", serviceCatalogId: null, appliesToAllServices: true, legacyAllServices: true,
  customerId: null, unitPrice: 10, currency: "BRL", origin: "base", rule: null, billingMode: null, validFrom: null, validTo: null,
  status: "active", isActive: true, createdAt: "2026-01-01T00:00:00Z",
};
const fullTariff: TariffItem = { ...legacyTariff, serviceCatalogId: "sc1", appliesToAllServices: false, legacyAllServices: false, billingMode: "UNIT", validFrom: "2026-02-01T00:00:00.000Z" };

type Sent = { method: string; body: Record<string, unknown> };

async function mount(element: React.ReactElement, reply: () => Response = () => Response.json({ data: {} })) {
  const sent: Sent[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    sent.push({ method: String(init?.method), body: JSON.parse(String(init?.body)) });
    return reply();
  };
  dom.storage.clear();
  const permissions = ["service_catalog:create", "service_catalog:update"];
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "tenant-test", role: "Gestor Operacional", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, element)))); });
  const byId = (id: string) => {
    const found = elements(container, (el) => el.getAttribute("id") === id)[0];
    assert.ok(found, `campo ${id} ausente`);
    return found;
  };
  const inputs = (name: string) => elements(container, (el) => el.localName === "input" && propsOf(el).name === name);
  const change = async (el: MiniDomElement, target: Record<string, unknown>) => {
    await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target }));
  };
  return {
    sent, container, byId, inputs, change,
    set: (id: string, value: string) => change(byId(id), { value }),
    async choose(name: string, value: string) {
      const radio = inputs(name).find((el) => propsOf(el).value === value);
      assert.ok(radio, `opção ${name}=${value} ausente`);
      await change(radio, { value, checked: true });
    },
    async submit() {
      const form = elements(container, (el) => el.localName === "form")[0]!;
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }));
    },
    async close() { await act(async () => root.unmount()); dom.doc.body.removeChild(container); globalThis.fetch = previous; },
  };
}

const service = (item: ServiceItem | null) => h(ServiceFormModal, { service: item, context, onClose: () => {}, onSaved: () => {} });
const tariff = (item: TariffItem | null) => h(TariffFormModal, {
  tariff: item, context, priceTables: [{ id: "pt1", label: "Tabela Padrão" }], services: [{ id: "sc1", label: "Guincho" }], customers: [], onClose: () => {}, onSaved: () => {},
});

async function fillService(view: Awaited<ReturnType<typeof mount>>) {
  await view.set("service-field-name", "Guincho leve");
  await view.set("service-field-category", "Remoção");
  await view.set("service-field-type", "reboque");
}

test("serviço novo: nada vem marcado e só o nome não grava", async () => {
  const view = await mount(service(null));
  try {
    for (const name of ["pricingMode", "isVehicleService"]) {
      assert.equal(view.inputs(name).length, 2);
      assert.ok(view.inputs(name).every((el) => propsOf(el).checked === false), `${name} veio marcado`);
    }
    await view.set("service-field-name", "Guincho leve");
    await view.submit();
    assert.equal(view.sent.length, 0);
    for (const message of ["Informe a categoria.", "Escolha o tipo de serviço.", "Escolha preço fixo ou sob orçamento.", "Responda se é um serviço de veículo."]) {
      assert.ok(text(view.container).includes(message), message);
    }
  } finally { await view.close(); }
});

test("serviço sem resposta sobre veículo não grava", async () => {
  const view = await mount(service(null));
  try {
    await fillService(view);
    await view.choose("pricingMode", "on_estimate");
    await view.submit();
    assert.equal(view.sent.length, 0);
    assert.match(text(view.container), /Responda se é um serviço de veículo\./);
  } finally { await view.close(); }
});

test("preço fixo exige valor maior que zero", async () => {
  const view = await mount(service(null));
  try {
    await fillService(view);
    await view.choose("pricingMode", "fixed");
    await view.choose("isVehicleService", "yes");
    for (const price of ["", "0,00"]) {
      await view.set("service-field-base-price", price);
      await view.submit();
      assert.equal(view.sent.length, 0, `gravou com "${price}"`);
      assert.match(text(view.container), /Preço fixo exige um valor maior que zero\./);
    }
    await view.set("service-field-base-price", "150,00");
    await view.submit();
    assert.equal(view.sent[0]?.body.pricingMode, "fixed");
    assert.equal(view.sent[0]?.body.basePrice, 150);
    assert.equal(view.sent[0]?.body.isVehicleService, true);
  } finally { await view.close(); }
});

test("sob orçamento desabilita o preço e limpa o valor antigo", async () => {
  const view = await mount(service(fixedService));
  try {
    await view.choose("pricingMode", "on_estimate");
    await view.choose("isVehicleService", "no");
    assert.equal(propsOf(view.byId("service-field-base-price")).disabled, true);
    await view.submit();
    assert.equal(view.sent[0]?.method, "PATCH");
    assert.equal(view.sent[0]?.body.pricingMode, "on_estimate");
    assert.equal(view.sent[0]?.body.basePrice, null);
    assert.equal(view.sent[0]?.body.isVehicleService, false);
  } finally { await view.close(); }
});

test("serviço antigo abre sem resposta inventada e diz o que falta", async () => {
  const view = await mount(service(legacyService));
  try {
    assert.ok([...view.inputs("pricingMode"), ...view.inputs("isVehicleService")].every((el) => propsOf(el).checked === false));
    assert.match(text(view.container), /Falta completar: categoria, tipo de serviço, forma de preço, se é de veículo\./);
    await view.submit();
    assert.equal(view.sent.length, 0);
  } finally { await view.close(); }
});

test("recusa do servidor sobre veículo aparece em português no campo", async () => {
  const view = await mount(service(fixedService), () => Response.json({ error: { reason: "service_is_vehicle_required", message: "is_vehicle_service must be declared" } }, { status: 422 }));
  try {
    await view.submit();
    assert.match(text(view.container), /Responda se é um serviço de veículo\./);
    assert.doesNotMatch(text(view.container), /is_vehicle_service/);
  } finally { await view.close(); }
});

async function fillTariff(view: Awaited<ReturnType<typeof mount>>) {
  await view.set("tariff-field-price-table", "pt1");
  await view.set("tariff-field-unit-price", "20");
  await view.set("tariff-field-origin", "Contrato");
}

test("tarifa nova: sem modalidade, vigência e escopo não grava", async () => {
  const view = await mount(tariff(null));
  try {
    assert.equal(propsOf(view.byId("tariff-field-billing-mode")).value, "");
    assert.equal(propsOf(view.byId("tariff-field-all-services")).checked, false);
    await fillTariff(view);
    await view.submit();
    assert.equal(view.sent.length, 0);
    for (const message of ["Escolha a modalidade de cobrança.", "Informe o início da vigência.", "Escolha um serviço ou marque que vale para todos."]) {
      assert.ok(text(view.container).includes(message), message);
    }
  } finally { await view.close(); }
});

test("tarifa para todos os serviços só com a marcação explícita", async () => {
  const view = await mount(tariff(null));
  try {
    await fillTariff(view);
    await view.set("tariff-field-service", "sc1");
    await view.change(view.byId("tariff-field-all-services"), { checked: true });
    assert.equal(propsOf(view.byId("tariff-field-service")).disabled, true);
    await view.set("tariff-field-billing-mode", "DAILY");
    await view.set("tariff-field-valid-from", "2026-03-01");
    await view.submit();
    const body = view.sent[0]?.body;
    assert.equal(body?.appliesToAllServices, true);
    assert.equal(body?.serviceCatalogId, undefined);
    assert.equal(body?.billingMode, "DAILY");
    assert.equal(body?.validFrom, "2026-03-01");
  } finally { await view.close(); }
});

test("tarifa de um serviço envia o serviço sem marcar todos", async () => {
  const view = await mount(tariff(null));
  try {
    await fillTariff(view);
    await view.set("tariff-field-service", "sc1");
    await view.set("tariff-field-billing-mode", "UNIT");
    await view.set("tariff-field-valid-from", "2026-03-01");
    await view.submit();
    assert.equal(view.sent[0]?.body.serviceCatalogId, "sc1");
    assert.equal(view.sent[0]?.body.appliesToAllServices, undefined);
  } finally { await view.close(); }
});

test("tarifa antiga abre sem resposta e grava o escopo escolhido", async () => {
  const view = await mount(tariff(legacyTariff));
  try {
    assert.equal(propsOf(view.byId("tariff-field-all-services")).checked, false);
    assert.equal(propsOf(view.byId("tariff-field-service")).disabled, false);
    assert.match(text(view.container), /Falta completar: modalidade de cobrança, início da vigência, para quais serviços vale\./);
    await view.submit();
    assert.equal(view.sent.length, 0);
    await view.change(view.byId("tariff-field-all-services"), { checked: true });
    await view.set("tariff-field-billing-mode", "UNIT");
    await view.set("tariff-field-valid-from", "2026-03-01");
    await view.submit();
    assert.equal(view.sent[0]?.method, "PATCH");
    assert.equal(view.sent[0]?.body.appliesToAllServices, true);
  } finally { await view.close(); }
});

test("tarifa completa mantém o escopo fixo e fora da edição", async () => {
  const view = await mount(tariff(fullTariff));
  try {
    assert.equal(propsOf(view.byId("tariff-field-service")).disabled, true);
    assert.equal(propsOf(view.byId("tariff-field-all-services")).disabled, true);
    await view.submit();
    assert.equal(view.sent[0]?.body.billingMode, "UNIT");
    for (const key of ["serviceCatalogId", "appliesToAllServices", "priceTableId", "customerId"]) {
      assert.equal(Object.hasOwn(view.sent[0]!.body, key), false, key);
    }
  } finally { await view.close(); }
});

for (const [reason, status, message] of [
  ["billing_mode_required_on_create", 422, "Escolha a modalidade de cobrança."],
  ["tariff_incomplete", 422, "Confira o início da vigência e para quais serviços a tarifa vale."],
  ["tariff_overlap", 409, "Já existe outra tabela publicada, com vigência sobreposta, para este serviço."],
  ["duplicate_tariff", 409, "Já existe uma tarifa igual a esta, com a mesma tabela, serviço e cliente."],
] as const) {
  test(`recusa do servidor ${reason} aparece em português`, async () => {
    const view = await mount(tariff(fullTariff), () => Response.json({ error: { reason, message: "raw server text" } }, { status }));
    try {
      await view.submit();
      assert.ok(text(view.container).includes(message), message);
      assert.doesNotMatch(text(view.container), /raw server text/);
    } finally { await view.close(); }
  });
}

test("tarifa com o valor em branco não grava como zero", async () => {
  const view = await mount(tariff(fullTariff));
  try {
    await view.set("tariff-field-unit-price", "  ");
    await view.submit();
    assert.equal(view.sent.length, 0);
    assert.match(text(view.container), /Valor unitário é obrigatório\./);
  } finally { await view.close(); }
});

test("nome de serviço repetido aparece em português no campo", async () => {
  const view = await mount(service(fixedService), () => Response.json({ error: { reason: "duplicate_name", message: "raw server text" } }, { status: 409 }));
  try {
    await view.submit();
    assert.match(text(view.container), /Já existe um serviço com este nome\./);
    assert.doesNotMatch(text(view.container), /raw server text/);
  } finally { await view.close(); }
});

test("categoria do serviço aceita os mesmos 80 caracteres do servidor", async () => {
  const view = await mount(service(fixedService));
  try {
    assert.equal(propsOf(view.byId("service-field-category")).maxLength, 80);
    await view.set("service-field-category", "c".repeat(80));
    await view.submit();
    assert.equal(view.sent[0]?.body.category, "c".repeat(80));
  } finally { await view.close(); }
});
