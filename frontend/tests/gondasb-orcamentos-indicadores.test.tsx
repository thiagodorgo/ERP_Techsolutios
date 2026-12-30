import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { elements, installMiniDom, propsOf, serialize, text } from "./helpers/mini-dom";
import { fixtureMenuResponse } from "./helpers/fixture-menu";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
// A borda HTTP é dublada: o modo mock do serviço devolve uma lista vazia de propósito.
const quote = {
  id: "orcamento-exemplo", number: "ORC-01", workOrderId: null, customerId: null,
  serviceCatalogId: "servico-exemplo", frozenUnitPrice: 125, frozenCurrency: "BRL", quantity: 2,
  frozenTotal: 250, priceSource: "manual", status: "draft", isActive: true,
  frozenAt: "2026-12-01T12:00:00Z", createdAt: "2026-12-01T12:00:00Z", version: 1,
  notes: null, vehiclePlate: "TST1A23", vehicleModel: "Modelo de exemplo", vehicleColor: "Prata",
  ownerName: "Pessoa de exemplo", yardId: "patio-exemplo", serviceAddress: "Origem de exemplo",
  serviceCity: "Cidade de exemplo", serviceState: "SP", destinationAddress: "Destino de exemplo",
  activationMode: "Telefone", missingFields: [], createdWorkOrderId: null, rejectionReason: null, rejectedAt: null,
};
const quotes = [quote, { ...quote, id: "orcamento-anulado", number: "ORC-02", status: "void" }];

async function montar(permissions: string[]) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    const path = new URL(String(input), "http://localhost").pathname;
    const data = path.endsWith("/service-quotes") ? quotes
      : path.endsWith("/service-catalog") ? [{ id: "servico-exemplo", name: "Serviço de exemplo", isActive: true }] : [];
    return new Response(JSON.stringify({ data, pagination: { limit: 200, offset: 0, total: data.length } }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const { mockSession, mockTenantContexts } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  dom.win.localStorage.clear();
  setStoredSessionPermissions(mockSession, permissions);
  const context = mockTenantContexts.find((item) => item.scope === "branch") ?? mockTenantContexts[0];
  assert.ok(context);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ ...context, permissions, tenantStatus: "active" }));
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { OrcamentosPage } = await import("../src/modules/registry/service-quotes/pages/OrcamentosPage");
  const container = dom.doc.createElement("div"); dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const settle = async () => { await act(async () => { for (let i = 0; i < 32; i += 1) await Promise.resolve(); }); };
  await act(async () => root.render(<MemoryRouter initialEntries={["/operations/quotes"]}><AuthProvider><TenantProvider><PermissionProvider><OrcamentosPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>));
  await settle();
  return { container, settle, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

test("orçamentos: quatro cartões e o recorte de anulados continua filtrando e pode ser retirado", async () => {
  const { container, settle, close } = await montar(["service_quotes:read"]);
  const cards = () => elements(container, (el) => el.localName === "button" && (el.getAttribute("class") ?? "").includes("pat-kpi--clickable"));
  const canceled = () => elements(container, (el) => el.localName === "button" && serialize(el).includes("Anulados"))[0];
  try {
    assert.equal(cards().length, 4, serialize(container));
    assert.ok(canceled());
    assert.equal(propsOf(canceled()!).type, "button");
    await act(async () => canceled()!.click()); await settle();
    assert.equal(canceled()!.getAttribute("aria-pressed"), "true");
    assert.equal(elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row")).length, 1);
    assert.match(serialize(container), /Anulados/);
    await act(async () => canceled()!.click()); await settle();
    assert.equal(canceled()!.getAttribute("aria-pressed"), "false");
    assert.equal(elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row")).length, 2);
  } finally {
    await close();
  }
});

test("orçamentos: busca somente lateral encontra o serviço e abre o detalhe", async () => {
  const { container, settle, close } = await montar(["service_quotes:read"]);
  try {
    assert.equal(elements(container, (el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar por OS")).length, 0);
    const row = elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row"))[0];
    assert.ok(row, "há dado real do repositório dublado");
    const service = elements(row, (el) => el.localName === "td")[1];
    assert.ok(service);
    assert.equal(text(service).trim(), "Serviço de exemplo", "o dublê também fornece a referência usada pela busca");
    const { findPaletteItems, getPaletteSources } = await import("../src/components/command-palette/sources");
    assert.equal(getPaletteSources().size, 1);
    const result = await findPaletteItems(text(service).trim());
    assert.ok(result.length > 0, "a fonte lateral preserva a busca pelos rótulos resolvidos");
    await act(async () => result[0]!.open()); await settle();
    assert.equal(elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-detail-row")).length, 1);
  } finally { await close(); }
});

test("orçamentos: o login sem a chave de leitura não oferece fonte na busca", async () => {
  const { close } = await montar([]);
  try {
    const { getPaletteSources } = await import("../src/components/command-palette/sources");
    assert.equal(getPaletteSources().size, 0);
  } finally { await close(); }
});
