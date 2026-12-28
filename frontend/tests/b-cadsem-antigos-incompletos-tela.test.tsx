import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toChequeDto, toChequeListDto } from "../../src/modules/cheques/cheque.dto";
import type { Cheque as ServerCheque } from "../../src/modules/cheques/cheque.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// CADASTROS F17 (tela): registro antigo continua visível, marcado e filtrável; apólice nova exige cobertura.
// Telas REAIS, rede dublada.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ChequesPage } = await import("../src/modules/finance/cheques/ChequesPage");
const { SegurosPage } = await import("../src/modules/fleet/insurance/pages/SegurosPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-antigos";
const PERMS = ["cheques:read", "cheques:update", "financial_accounts:read", "insurance_policies:read", "insurance_policies:create", "insurance_policies:update"];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const at = new Date("2026-11-01T12:00:00.000Z");
const cheque = (id: string, over: Partial<ServerCheque>): ServerCheque => ({ id, tenantId: TENANT_ID, accountId: "acc-1", direction: "received", chequeNumber: id, bank: "Banco", amount: 100, currency: "BRL", status: "registered", createdAt: at, updatedAt: at, ...over });
const CHEQUES = [cheque("antigo", { isSight: false }), cheque("vista", { isSight: true })];

const policy = (id: string, cobertura: string | null) => ({ id, vehicleId: "veh-1", seguradora: `Seguradora ${id}`, numeroApolice: `AP-${id}`, vigenciaInicio: "2026-01-01", vigenciaFim: "2027-12-31", valor: 1000, cobertura, status: "vigente", isActive: true, createdAt: at.toISOString(), updatedAt: at.toISOString() });

let policyTotal = 2;
const writes: string[] = [];

function installFetch() {
  writes.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push(`${method} ${url.pathname}`);
      return json(422, { error: { code: "X", reason: "coverage_required", message: "x" } });
    }
    if (url.pathname === "/cheques") return json(200, toChequeListDto({ items: CHEQUES, total: CHEQUES.length, limit: 20, offset: 0 }));
    const one = /^\/cheques\/([^/]+)$/.exec(url.pathname);
    if (one) return json(200, { data: toChequeDto(CHEQUES.find((c) => c.id === one[1])!) });
    if (url.pathname === "/insurance-policies") return json(200, { items: [policy("velha", null), policy("completa", "Casco")], pagination: { limit: 100, offset: 0, total: policyTotal } });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto" } });
  }) as typeof fetch;
}

async function mount(Page: () => unknown, path: string) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...PERMS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions: PERMS, enabledModules: ["dashboard", "finance", "fleet"], scope: "tenant" }),
  );
  installFetch();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Page as never))))));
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

const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const button = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim().startsWith(label))[0];
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => {
    (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

test("cheque antigo sem data aparece marcado na linha; o à vista, não", async () => {
  const { container, unmount } = await mount(ChequesPage, "/finance/cheques");
  assert.match(text(row(container, "antigo")!), /Sem bom-para/);
  assert.doesNotMatch(text(row(container, "vista")!), /Sem bom-para/);
  await unmount();
});

test("apólice sem cobertura: marcada, contada e filtrada; o filtro sai com um clique", async () => {
  policyTotal = 2;
  const { container, unmount } = await mount(SegurosPage, "/frota/seguros");
  assert.match(text(row(container, "velha")!), /Sem cobertura/);
  assert.doesNotMatch(text(row(container, "completa")!), /Sem cobertura/);
  assert.match(text(button(container, "Apólices incompletas")!), /\(1\)/);
  await press(button(container, "Apólices incompletas"));
  assert.ok(row(container, "velha"));
  assert.equal(row(container, "completa"), undefined);
  await press(button(container, "Apólices incompletas"));
  assert.ok(row(container, "completa"));
  await unmount();
});

test("com a lista cortada pelo servidor não há filtro nem contagem, só a marca", async () => {
  policyTotal = 900;
  const { container, unmount } = await mount(SegurosPage, "/frota/seguros?cadastro=incompleto");
  assert.equal(button(container, "Apólices incompletas"), undefined);
  assert.match(text(row(container, "velha")!), /Sem cobertura/);
  assert.ok(row(container, "completa"), "o endereço não filtra a lista parcial");
  await unmount();
});

test("apólice nova sem cobertura não é enviada e o campo diz o motivo", async () => {
  policyTotal = 2;
  const { container, unmount } = await mount(SegurosPage, "/frota/seguros");
  await press(button(container, "Nova apólice"));
  const form = elements(container, (el) => el.localName === "form")[0]!;
  await act(async () => {
    (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {} });
  });
  await settle();
  assert.match(text(container), /Informe a cobertura da apólice\./);
  const area = elements(container, (el) => el.localName === "textarea")[0]!;
  assert.equal(propsOf(area).required, true);
  assert.equal(writes.length, 0);
  await unmount();
});
