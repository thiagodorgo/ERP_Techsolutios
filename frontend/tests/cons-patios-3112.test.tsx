import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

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
const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");

const { TenantChecklistsPage } = await import("../src/modules/checklists/pages/TenantChecklistsPage");
const { listMockTenantChecklists } = await import("../src/modules/checklists/checklist.mock");
const MODEL = { ...(await listMockTenantChecklists())[0]!, id: "modelo-1" };

const h = React.createElement as (type: any, props?: any, ...children: any[]) => React.ReactElement;
const act = (React as unknown as { act: (run: () => Promise<void> | void) => Promise<void> }).act;
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });

const CONTEXT = { tenantId: "org-teste", token: "tok" };
const PERMISSIONS = ["yard:read", "yard:create", "yard:update", "suppliers:read", "inventory_items:read", "guincheiros:read", "vehicles:read", "financial_titles:create", "tenant_checklists:read"];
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
