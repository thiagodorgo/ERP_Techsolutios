import assert from "node:assert/strict";
import test from "node:test";

import { toChequeListDto } from "../../src/modules/cheques/cheque.dto";
import type { Cheque as ServerCheque } from "../../src/modules/cheques/cheque.types";
import { elements, installMiniDom, type MiniDomElement } from "./helpers/mini-dom";

// Outra aba troca a organização (evento `storage`): o conteúdo da rota é desmontado pela <RecordBoundary>, a moldura que
// os dois layouts põem em volta do <Outlet /> (a guarda b-grv-troca-registro-rotas prova isso). Nada da organização
// anterior sobrevive. Trocar de filial não recomeça a tela. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { RecordBoundary } = await import("../src/components/shell/RecordBoundary");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { FieldOperatorsPage } = await import("../src/modules/dispatch/pages/FieldOperatorsPage");
const { ChequesPage } = await import("../src/modules/finance/cheques/ChequesPage");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const TENANT_ID = "org-cheques";
const FINANCE = ["cheques:read", "cheques:create", "cheques:update", "financial_entries:read", "financial_entries:create", "financial_accounts:read", "financial_titles:read"];

const at = new Date("2026-11-01T12:00:00.000Z");
function serverCheque(over: Partial<ServerCheque>): ServerCheque {
  return { id: "chq-x", tenantId: TENANT_ID, accountId: "acc-bb", direction: "received", chequeNumber: "000100", bank: "Banco do Brasil", amount: 100, currency: "BRL", status: "registered", createdAt: at, updatedAt: at, ...over };
}

const FIXTURE: ServerCheque[] = [
  serverCheque({ id: "chq-data", chequeNumber: "010245", dueDate: new Date("2026-11-09T03:00:00.000Z"), isSight: false }),
  serverCheque({ id: "chq-vista", chequeNumber: "087120", isSight: true }),
];
const SUMMARY = {
  receivable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  payable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-11", inflow: 0, outflow: 0 },
  cash: { totalBalance: 0, accountCount: 1, currency: "BRL" },
  cheques: { pendingReceivedCount: 2, pendingReceivedAmount: 5550, pendingIssuedCount: 1, pendingIssuedAmount: 760, linkedPendingCount: 0, linkedPendingAmount: 0 },
  cashFlow: [],
  recentTitles: [],
};
const ACCOUNTS = { items: [{ id: "acc-bb", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 0, bankName: "BB", status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } };

const PERMISSIONS = ["field_dispatch:read", "field_location:read", "cheques:read", "cheques:update", "financial_accounts:read"];
const CONTEXT = {
  tenantId: TENANT_ID, tenantName: "Organização A", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
  role: "Financeiro", permissions: PERMISSIONS, enabledModules: ["dashboard", "finance"], scope: "tenant",
};
const STORAGE_KEY = "erp-techsolutions.active-context";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const locations = (name: string) =>
  json({ data: [{ id: name, operatorUserId: name, displayName: name, teamName: "Equipe", status: "available", latitude: 0, longitude: 0, capturedAt: new Date().toISOString() }] });

type Respond = (url: URL) => Response | Promise<Response>;

async function montar(Page: () => React.ReactNode, respond: Respond) {
  const server = { respond };
  globalThis.fetch = (async (input: RequestInfo | URL) => server.respond(new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`))) as typeof fetch;
  window.localStorage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...PERMISSIONS] } });
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(CONTEXT));

  let tenant!: ReturnType<typeof useTenantContext>;
  const Espia = () => {
    tenant = useTenantContext();
    return null;
  };
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/tela"]}>
        <AuthProvider><TenantProvider><PermissionProvider><Espia /><RecordBoundary><Page /></RecordBoundary></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();
  const outraAba = async (tenantId: string) => {
    const newValue = JSON.stringify({ ...CONTEXT, tenantId, tenantName: "Organização B" });
    window.localStorage.setItem(STORAGE_KEY, newValue);
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("storage"), { key: STORAGE_KEY, newValue }));
    });
    await esperar();
  };
  const trocarFilial = async () => {
    await act(async () => { tenant.setActiveContext({ ...tenant.activeContext!, branchId: "fil-2", branchName: "Filial" }); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  const busca = () => elements(container as MiniDomElement, (el) => el.localName === "input")[0]!;
  return { server, container, esperar, outraAba, trocarFilial, fechar, busca, texto: () => container.textContent ?? "" };
}

test("operadores: outra aba troca a organização e a leitura nova falha — nada da anterior aparece", async () => {
  const tela = await montar(FieldOperatorsPage, () => locations("Pessoa da Organização A"));
  assert.match(tela.texto(), /Pessoa da Organização A/);
  tela.server.respond = () => json({ error: { message: "falhou" } }, 500);
  await tela.outraAba("org-b");
  assert.doesNotMatch(tela.texto(), /Pessoa da Organização A/);
  await tela.fechar();
});

// A resposta presa é a do primeiro contexto; só é solta depois que o contexto novo já respondeu.
function presa(nome: string) {
  let soltar!: () => void;
  const pronta = new Promise<Response>((resolve) => { soltar = () => resolve(locations(nome)); });
  return { pronta, soltar: () => soltar() };
}

for (const [caso, mudar] of [
  ["outra organização", (tela: Awaited<ReturnType<typeof montar>>) => tela.outraAba("org-b")],
  ["outra filial (mesma tela montada)", (tela: Awaited<ReturnType<typeof montar>>) => tela.trocarFilial()],
] as const) {
  test(`operadores: resposta atrasada do contexto antigo não aparece — ${caso}`, async () => {
    const antiga = presa("Pessoa Antiga");
    const tela = await montar(FieldOperatorsPage, () => antiga.pronta);
    tela.server.respond = () => locations("Pessoa Nova");
    await mudar(tela);
    assert.match(tela.texto(), /Pessoa Nova/);
    await act(async () => { antiga.soltar(); });
    await tela.esperar();
    assert.match(tela.texto(), /Pessoa Nova/);
    assert.doesNotMatch(tela.texto(), /Pessoa Antiga/);
    await tela.fechar();
  });
}

test("cheques: outra aba troca a organização e a leitura nova falha — nem lista nem resumo da anterior", async () => {
  const respond: Respond = (url) => {
    if (url.pathname.endsWith("/cheques")) return json(toChequeListDto({ items: FIXTURE, total: FIXTURE.length, limit: 20, offset: 0 }));
    if (url.pathname.endsWith("/financial-summary")) return json({ data: SUMMARY });
    if (url.pathname.endsWith("/financial-accounts")) return json(ACCOUNTS);
    return json({ error: { message: "não previsto" } }, 404);
  };
  const tela = await montar(ChequesPage, respond);
  assert.match(tela.texto(), /010245/);
  assert.match(tela.texto(), /5\.550/);
  // Na organização nova só o resumo falha: é o caminho em que o último resumo bom reapareceria se a tela ficasse montada.
  tela.server.respond = (url) =>
    url.pathname.endsWith("/financial-summary") ? json({ error: { message: "falhou" } }, 500)
      : url.pathname.endsWith("/cheques") ? json(toChequeListDto({ items: [], total: 0, limit: 20, offset: 0 })) : respond(url);
  await tela.outraAba("org-b");
  assert.doesNotMatch(tela.texto(), /010245|087120|5\.550/);
  await tela.fechar();
});

test("operadores: trocar de filial não perde o que está digitado", async () => {
  const tela = await montar(FieldOperatorsPage, () => locations("Pessoa de Campo"));
  const input = tela.busca();
  const props = Object.entries(input).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: unknown) => void };
  await act(async () => { props.onChange({ target: { value: "Pessoa" }, currentTarget: { value: "Pessoa" } }); });
  await tela.trocarFilial();
  assert.equal((tela.busca() as unknown as { value: string }).value, "Pessoa");
  await tela.fechar();
});
