import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// Telas que escolhem, nomeiam ou filtram pátio no navegador: o 101º pátio aparece, e a falha na segunda página é dita na
// tela em vez de virar uma lista curta. DOM mínimo antes de qualquer import de React.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
const { SupplierFormModal } = await import("../src/modules/registry/suppliers/components/SupplierFormModal");
const { ReboqueFormModal } = await import("../src/modules/fleet/reboques/components/ReboqueFormModal");
const { GuincheiroFormModal } = await import("../src/modules/fleet/guincheiros/components/GuincheiroFormModal");
const { VehicleFormModal } = await import("../src/modules/registry/vehicles/components/VehicleFormModal");
const { PurchaseDraftModal } = await import("../src/modules/fleet/purchasing/pages/PurchaseDraftModal");
const { NovoTituloModal } = await import("../src/modules/finance/titles/components/NovoTituloModal");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
const { GuincheirosPage } = await import("../src/modules/fleet/guincheiros/pages/GuincheirosPage");
const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");

const { TenantChecklistsPage } = await import("../src/modules/checklists/pages/TenantChecklistsPage");
const { listMockTenantChecklists } = await import("../src/modules/checklists/checklist.mock");
const MODEL = { ...(await listMockTenantChecklists())[0]!, id: "modelo-1" };

const h = React.createElement as (type: any, props?: any, ...children: any[]) => React.ReactElement;
const act = (React as unknown as { act: (run: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });

const CONTEXT = { tenantId: "org-teste", token: "tok" };
const PERMISSIONS = ["yard:read", "yard:create", "yard:update", "suppliers:read", "inventory_items:read", "guincheiros:read", "vehicles:read", "financial_titles:create", "tenant_checklists:read", "provider_vehicles:read", "tow_drivers:read"];
const TOTAL = 130;

/** 130 pátios no servidor, de 100 em 100; `broken` derruba só a segunda página. */
function serveYards(broken: boolean) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://local");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (url.pathname.endsWith("/tenant/checklists")) return json(200, { data: [MODEL] });
    if (url.pathname.endsWith("/tenant/checklists/applicability")) return json(200, { data: [{ id: "regra-1", templateId: MODEL.id, role: "impound_intake", yardId: `yard-${TOTAL}`, isActive: true }] });
    if (!url.pathname.endsWith("/yards")) return json(200, { data: [], items: [], pagination: { total: 0, limit: 100, offset } });
    if (broken && offset > 0) return json(503, { error: { code: "UNAVAILABLE", message: "fora do ar" } });
    const items = Array.from({ length: Math.max(0, Math.min(100, TOTAL - offset)) }, (_, index) => ({ id: `yard-${offset + index + 1}`, name: `Pátio nº ${offset + index + 1}`, is_active: true, status: "active" }));
    return json(200, { items, pagination: { total: TOTAL, limit: 100, offset } });
  }) as typeof fetch;
}

async function mount(node: unknown) {
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, PERMISSIONS);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz",
    role: "Operador", permissions: PERMISSIONS, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(() => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  await settle();
  return { shown: () => text(dom.doc.body), unmount: async () => { await act(() => root.unmount()); container.remove?.(); } };
}

const noop = () => undefined;
const NOVO_TITULO = {
  context: CONTEXT, personId: "p-1", accounts: [], history: [], onCreated: noop, onUncertain: noop, onClose: noop,
  options: { costCenters: [], origins: [], loading: false, failed: false, forbidden: false, refresh: noop },
  access: { readSuppliers: false, createSuppliers: false, manageWorkshop: false, readYards: true },
};
const CHOICE = /Pátio nº 130/;
const SCREENS: readonly [string, () => unknown, RegExp, RegExp][] = [
  ["fornecedor", () => h(SupplierFormModal, { supplier: null, context: CONTEXT, onClose: noop, onSaved: noop }), CHOICE, /A lista de pátios não carregou/],
  ["reboque", () => h(ReboqueFormModal, { reboque: null, context: CONTEXT, onClose: noop, onSaved: noop }), CHOICE, /A lista de pátios não carregou/],
  ["guincheiro", () => h(GuincheiroFormModal, { guincheiro: null, context: CONTEXT, equipment: { status: "denied" }, onClose: noop, onSaved: noop }), CHOICE, /A lista de pátios não carregou/],
  ["viatura", () => h(VehicleFormModal, { vehicle: null, context: CONTEXT, onClose: noop, onSaved: noop }), CHOICE, /Não foi possível carregar os pátios|pátios não/],
  ["compra", () => h(PurchaseDraftModal, { context: CONTEXT, permissions: PERMISSIONS, kind: "order", current: null, onClose: noop, onSave: async () => undefined }), CHOICE, /Não foi possível consultar os cadastros/],
  ["conta a pagar", () => h(NovoTituloModal, NOVO_TITULO), CHOICE, /A lista de pátios não carregou/],
  ["onde o checklist vale", () => h(TenantChecklistsPage, { initialExpandedId: MODEL.id }), CHOICE, /1 pátio específico\. Não foi possível ler os nomes agora/],
  ["cadastro de pátios", () => h(PatiosPage), /de 130/, /Não foi possível carregar os pátios/],
];

test("pátios: o 101º em diante aparece em toda tela de escolha, e a falha na segunda página é dita", async (t) => {
  for (const [name, node, complete, failed] of SCREENS) {
    await t.test(name, async () => {
      serveYards(false);
      const whole = await mount(node());
      try {
        assert.match(whole.shown(), complete);
        if (name !== "viatura") assert.doesNotMatch(whole.shown(), failed);
      } finally { await whole.unmount(); }
      serveYards(true);
      const partial = await mount(node());
      try {
        assert.match(partial.shown(), failed);
        assert.doesNotMatch(partial.shown(), /Pátio nº/, "lista pela metade não passa por completa");
      } finally { await partial.unmount(); }
    });
  }
});

// Estas quatro percorrem as páginas no próprio arquivo; a configuração fiscal é do pacote fiscal.
const OWN_PAGING = ["finance/fiscal-configuration/useFiscalConfiguration.ts", "finance/yard-stamps/YardStampsPage.tsx", "patios/yards/yards.service.ts",
  "registry/authority-credentials/authority-credentials.service.ts", "registry/authority-units/authority-units.service.ts", "users/useUserYardOptions.ts"];

test("pátios: nenhuma outra tela lê uma página só", () => {
  const root = fileURLToPath(new URL("../src/modules/", import.meta.url));
  const files = (readdirSync(root, { recursive: true }) as string[]).map((file) => file.replaceAll("\\", "/")).filter((file) => /\.tsx?$/.test(file));
  const single = files.filter((file) => /(?<!readAllPages\(\(page\) => )\blistYardsFromApi\(/.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(single.sort(), OWN_PAGING);
});

const TOW = { id: "reb-1", plate: "TST0A01", kind: "RAMPA", supplierId: "fornecedor-130", yardId: "yard-1", isActive: true, authorizedUntil: null, authorizationStatus: "NONE", createdAt: "2026-09-03T12:00:00.000Z" };
const DRIVER = { id: "gui-1", fullName: "Guincheiro Sintético", supplierId: "fornecedor-130", yardId: "yard-1", userId: null, isActive: true, createdAt: "2026-09-03T12:00:00.000Z" };

/** 130 registros em `route`, com a busca por nome do servidor; `broken` derruba só a segunda página. Um reboque e um guincheiro do 130º. */
function serveCatalog(route: "suppliers" | "branches", name: string, broken: boolean) {
  const requests: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://local");
    requests.push(url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const list = (items: unknown[], total = items.length) => json(200, { items, pagination: { total, limit: 100, offset } });
    for (const [path, row] of [["/provider-vehicles", TOW], ["/tow-drivers", DRIVER]] as const) {
      if (url.pathname.endsWith(path)) return list([row]);
      if (url.pathname.endsWith(`${path}/${row.id}`)) return json(200, row);
    }
    if (!url.pathname.endsWith(`/${route}`)) return list([]);
    if (broken && offset > 0) return json(503, { error: { code: "UNAVAILABLE", message: "fora do ar" } });
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const all = Array.from({ length: TOTAL }, (_, index) => ({ id: `${route === "suppliers" ? "fornecedor" : "filial"}-${index + 1}`, name: `${name} nº ${index + 1}`, kind: "FILIAL", isActive: true, is_active: true }))
      .filter((item) => item.name.toLowerCase().includes(search));
    return list(all.slice(offset, offset + 100), all.length);
  }) as typeof fetch;
  return { reads: () => requests.filter((url) => url.pathname.endsWith(`/${route}`)).length };
}

/** Abre a linha da lista pelo mesmo clique da tela. */
async function openRow(label: string) {
  const row = elements(dom.doc.body, (el) => el.localName === "tr" && text(el).includes(label))[0];
  assert.ok(row, `linha ${label} na lista`);
  await act(() => (propsOf(row).onClick as (event: unknown) => void)({ target: row, currentTarget: row, preventDefault: noop, stopPropagation: noop }));
  await settle();
}

const UNREAD = /Fornecedor\s*Não foi possível ler agora/;
const CATALOGS: readonly [string, "suppliers" | "branches", string, () => unknown, RegExp, string?][] = [
  ["fornecedor no reboque", "suppliers", "Prestador", () => h(ReboqueFormModal, { reboque: null, context: CONTEXT, onClose: noop, onSaved: noop }), /A lista de fornecedores não carregou/],
  ["fornecedor no guincheiro", "suppliers", "Prestador", () => h(GuincheiroFormModal, { guincheiro: null, context: CONTEXT, equipment: { status: "denied" }, onClose: noop, onSaved: noop }), /A lista de fornecedores não carregou/],
  ["filial no fornecedor", "branches", "Filial", () => h(SupplierFormModal, { supplier: null, context: CONTEXT, onClose: noop, onSaved: noop }), /A lista de filiais não carregou/],
  ["detalhe do reboque", "suppliers", "Prestador", () => h(ReboquesPage), UNREAD, TOW.plate],
  ["lista de guincheiros", "suppliers", "Prestador", () => h(GuincheirosPage), /Não foi possível carregar fornecedores ou pátios/],
];

test("fornecedores e filiais: o 101º em diante aparece, e a falha na segunda página é dita", async (t) => {
  for (const [title, route, name, node, failed, row] of CATALOGS) {
    await t.test(title, async () => {
      const server = serveCatalog(route, name, false);
      const whole = await mount(node());
      try {
        if (row) await openRow(row);
        assert.match(whole.shown(), new RegExp(`${name} nº 130`));
        assert.doesNotMatch(whole.shown(), failed);
        assert.equal(server.reads(), 2, "duas páginas, sem leitura por linha");
      } finally { await whole.unmount(); }
      serveCatalog(route, name, true);
      const partial = await mount(node());
      try {
        if (row) await openRow(row);
        assert.match(partial.shown(), failed);
        assert.doesNotMatch(partial.shown(), new RegExp(`${name} nº`), "lista pela metade não passa por completa");
      } finally { await partial.unmount(); }
    });
  }
});

test("conta a pagar: a busca do fornecedor no servidor alcança o 130º", async () => {
  serveCatalog("suppliers", "Prestador", false);
  const view = await mount(h(NovoTituloModal, { ...NOVO_TITULO, access: { ...NOVO_TITULO.access, readSuppliers: true } }));
  try {
    assert.doesNotMatch(view.shown(), /Prestador nº 130/);
    const field = elements(dom.doc.body, (el) => el.getAttribute("aria-label") === "Buscar fornecedor pelo nome")[0];
    assert.ok(field, "com mais de 100 fornecedores a busca aparece");
    await act(() => (propsOf(field).onChange as (event: unknown) => void)({ target: { value: "nº 130" } }));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 350)));
    await settle();
    assert.match(view.shown(), /Prestador nº 130/);
  } finally { await view.unmount(); }
});
