import assert from "node:assert/strict";
import test from "node:test";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");
const { addDays, businessToday } = await import("../src/modules/fleet/reboques/reboques.adapter");

const act = React.act;
const TODAY = businessToday();
const ALL = ["screen:registry.providerVehicles", "provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"];
const rows = [
  { id: "expired", plate: "EXP1A11", isActive: true, authorizedUntil: addDays(TODAY, -10), authorizationStatus: "EXPIRED" },
  { id: "today", plate: "HOJ2B22", isActive: true, authorizedUntil: TODAY, authorizationStatus: "EXPIRING" },
  { id: "valid", plate: "VIG3C33", isActive: true, authorizedUntil: addDays(TODAY, 30), authorizationStatus: "VALID" },
  { id: "inactive", plate: "INA4D44", isActive: false, authorizedUntil: null, authorizationStatus: "NONE" },
].map((row) => ({ ...row, kind: "RAMPA", supplierId: "supplier", yardId: "yard", createdAt: "2026-12-01T12:00:00Z" }));

type RequestLog = { path: string; method: string; body?: Record<string, unknown> };
function server(options: { detailFails?: () => boolean; missingDetail?: boolean; rejectWrites?: boolean; failLists?: () => boolean; listStatus?: () => number; detailParents?: boolean } = {}) {
  const calls: RequestLog[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    const url = new URL(String(input), "http://local");
    calls.push({ path: url.pathname, method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const list = (items: unknown[]) => json({ items, pagination: { limit: 100, offset: 0, total: items.length } });
    if (options.rejectWrites && init?.method === "PATCH") return json({ error: { code: "PROVIDER_VEHICLE_UNPROCESSABLE" } }, 422);
    if (url.pathname === "/api/v1/suppliers") return list([{ id: "supplier", name: "Prestador Central", isActive: true }, ...(options.detailParents ? [{ id: "supplier-current", name: "Prestador Atual", isActive: true }] : [])]);
    if (url.pathname === "/api/v1/yards") return list([{ id: "yard", name: "Pátio Central", isActive: true }, ...(options.detailParents ? [{ id: "yard-current", name: "Pátio Atual", isActive: true }] : [])]);
    if (url.pathname === "/api/v1/provider-vehicles") {
      const status = options.listStatus?.() ?? 200;
      if (status !== 200) return json({ error: { code: "DENIED" } }, status);
      if (options.failLists?.()) return json({ error: { code: "UNAVAILABLE" } }, 503);
      const authorization = url.searchParams.get("authorization");
      const active = url.searchParams.get("is_active");
      return list(rows.filter((row) => (active === null || String(row.isActive) === active) && (!authorization || row.authorizationStatus.toLowerCase() === authorization)));
    }
    if (url.pathname.startsWith("/api/v1/provider-vehicles/")) {
      if (options.detailFails?.()) return json({ error: { code: "UNAVAILABLE" } }, 503);
      if (options.missingDetail) return json({ data: null });
      const row = rows.find((item) => url.pathname.endsWith(`/${item.id}`));
      return json({ data: { ...row, ...(options.detailParents ? { supplierId: "supplier-current", yardId: "yard-current" } : {}), brand: "Marca operacional", model: "Modelo operacional", trailerPlate: "REB5E55", transporterPartyId: "owner" } });
    }
    if (url.pathname === "/api/v1/parties/owner") return json({ data: { displayName: "Proprietário •••" } });
    return list([]);
  }) as typeof fetch;
  return calls;
}

async function mount(route = "/cadastros/reboques", permissions = ALL) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-test", tenantName: "Organização de teste", tenantStatus: "active", branchId: "branch-test", branchName: "Unidade", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "branch" }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  let changeBranch: () => void = () => { throw new Error("Controle de contexto não montado"); };
  function ContextControl() {
    const { activeContext, setActiveContext } = useTenantContext();
    changeBranch = () => { if (activeContext) setActiveContext({ ...activeContext, branchId: "branch-other" }); };
    return null;
  }
  await act(async () => {
    root.render(React.createElement(MemoryRouter, { initialEntries: [route] },
      React.createElement(AuthProvider, null, React.createElement(TenantProvider, null,
        React.createElement(PermissionProvider, null, React.createElement(ContextControl), React.createElement(ReboquesPage))))));
  });
  return {
    container,
    async changeBranch() { await act(async () => changeBranch()); },
    async close() {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
const button = (root: MiniDomElement, label: RegExp) => buttons(root).find((el) => label.test(text(el)));
const bodyRows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row"));
async function click(element: MiniDomElement | undefined) {
  assert.ok(element, "elemento operacional presente");
  await act(async () => { (propsOf(element).onClick as (event: unknown) => void)({ preventDefault() {} }); });
}
async function openRow(root: MiniDomElement, plate: string) {
  await click(bodyRows(root).find((row) => text(row).includes(plate)));
}

test("T-F01: autorização é vista dos mesmos equipamentos, sem duplicar nem gravar ao consultar", async () => {
  const calls = server();
  const page = await mount();
  try {
    assert.equal(bodyRows(page.container).length, 4);
    await click(button(page.container, /Autorização de transporte/));
    await click(button(page.container, /Vencidas?/));
    assert.deepEqual(bodyRows(page.container).map(text), [assertRow(page.container, "EXP1A11")]);
    assert.doesNotMatch(text(page.container), /mostrando os primeiros/, "total é o da consulta filtrada");
    await openRow(page.container, "EXP1A11");
    assert.ok(calls.some((call) => call.path === "/api/v1/provider-vehicles/expired"));
    assert.equal(calls.some((call) => call.method !== "GET"), false);
    assert.match(text(page.container), /Vencida/);
    assert.ok(text(page.container).includes(rows[0].authorizedUntil!.split("-").reverse().join("/")), "validade vencida é a data devolvida");
  } finally { await page.close(); }
});

function assertRow(root: MiniDomElement, plate: string) {
  const row = bodyRows(root).find((item) => text(item).includes(plate));
  assert.ok(row, `linha ${plate} presente`);
  return text(row);
}

test("T-F02: card Inativos substitui autorização sem perder o filtro novo", async () => {
  server();
  const page = await mount("/cadastros/reboques?autorizacao=vencida");
  try {
    await click(button(page.container, /Inativos/));
    assert.equal(bodyRows(page.container).length, 1);
    assert.match(text(bodyRows(page.container)[0]), /INA4D44/);
    assert.doesNotMatch(text(page.container), /mostrando os primeiros/, "filtro local não é truncamento da consulta");
    assert.equal(buttons(page.container).filter((el) => hasClass(el, "pat-kpi") && el.getAttribute("aria-pressed") === "true").length, 1);
    await click(button(page.container, /Todos/));
    assert.equal(bodyRows(page.container).length, 4);
  } finally { await page.close(); }
});

test("T-F03: gráfico substitui autorização por vencimento do dia, com filtro removível", async () => {
  server();
  const page = await mount("/cadastros/reboques?autorizacao=vigente");
  try {
    const day = buttons(page.container).find((el) => el.getAttribute("aria-label")?.includes("1 reboque(s) vencem neste dia"));
    await click(day);
    assert.equal(bodyRows(page.container).length, 1);
    assert.match(text(bodyRows(page.container)[0]), /HOJ2B22/);
    assert.match(text(page.container), /vencem em/);
    await click(buttons(page.container).find((el) => el.getAttribute("aria-label") === "Limpar filtro"));
    assert.equal(bodyRows(page.container).length, 4);
  } finally { await page.close(); }
});

test("T-F04: erro no detalhe aparece e Tentar novamente recupera os campos do servidor", async () => {
  let fails = true;
  server({ detailFails: () => fails });
  const page = await mount();
  try {
    await openRow(page.container, "EXP1A11");
    assert.match(text(page.container), /Não foi possível carregar o detalhe/);
    fails = false;
    await click(button(page.container, /Tentar novamente/));
    assert.match(text(page.container), /Marca operacional Modelo operacional/);
    assert.match(text(page.container), /REB5E55/);
    assert.doesNotMatch(text(page.container), /Não foi possível carregar o detalhe/);
  } finally { await page.close(); }
});

test("T-F05: detalhe ausente não é guardado como se tivesse sido lido", async () => {
  server({ missingDetail: true });
  const page = await mount();
  try {
    await openRow(page.container, "EXP1A11");
    assert.match(text(page.container), /Não foi possível carregar o detalhe/);
    assert.ok(button(page.container, /Tentar novamente/));
  } finally { await page.close(); }
});

test("T-F06: detalhe concilia campos e nome mascarado; Enter e Espaço mantêm só uma linha aberta", async () => {
  const calls = server();
  const page = await mount("/cadastros/reboques", [...ALL, "parties:read"]);
  const press = async (plate: string, key: string) => {
    const row = bodyRows(page.container).find((item) => text(item).includes(plate));
    assert.ok(row);
    await act(async () => { (propsOf(row).onKeyDown as (event: unknown) => void)({ key, preventDefault() {} }); });
  };
  try {
    await press("EXP1A11", "Enter");
    for (const field of ["Placa do reboque", "REB5E55", "Marca operacional Modelo operacional", "Rampa", "Prestador Central", "Pátio Central", "Autorizado até", "Proprietário •••"]) {
      assert.ok(text(page.container).includes(field), `campo conciliado: ${field}`);
    }
    await press("VIG3C33", " ");
    assert.equal(elements(page.container, (el) => hasClass(el, "pat-ab-detail-row")).length, 1);
    await press("VIG3C33", "Escape");
    assert.equal(elements(page.container, (el) => hasClass(el, "pat-ab-detail-row")).length, 0);
    assert.equal(calls.some((call) => call.method !== "GET"), false);
  } finally { await page.close(); }
});

test("T-F02b: edição comum não renova; Renovar envia somente intenção explícita", async () => {
  const { updateReboque, renewReboqueAuthorization } = await import("../src/modules/fleet/reboques/reboques.service");
  const calls: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return Response.json({ data: rows[0] });
  }) as typeof fetch;
  const context = { token: "test-token", tenantId: "org-test", permissions: ALL };
  const updated = await updateReboque(context, "expired", { plate: "NOV6F66" });
  await updateReboque(context, "expired", { isActive: false });
  await renewReboqueAuthorization(context, "expired");
  assert.deepEqual(calls, [{ plate: "NOV6F66" }, { isActive: false }, { renewAuthorization: true }]);
  assert.equal(updated?.authorizedUntil, rows[0].authorizedUntil, "data exibida continua vindo da resposta");
});

test("T-F07: edição recusada mantém formulário, mensagem e validade anterior", async () => {
  const calls = server({ rejectWrites: true });
  const page = await mount();
  try {
    await openRow(page.container, "EXP1A11");
    await click(button(page.container, /\bEditar\b/));
    const input = elements(dom.doc.body, (el) => el.getAttribute("id") === "reboque-plate")[0];
    assert.ok(input, "formulário de edição aberto");
    await act(async () => { (propsOf(input).onChange as (event: unknown) => void)({ target: { value: "NOV6F66" } }); });
    const form = elements(dom.doc.body, (el) => el.localName === "form")[0];
    assert.ok(form);
    await act(async () => { await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }); });
    assert.match(text(dom.doc.body), /Não foi possível salvar/);
    assert.ok(elements(dom.doc.body, (el) => el.getAttribute("id") === "reboque-plate").length, "recusa não fecha formulário");
    assert.ok(text(page.container).includes(rows[0].authorizedUntil!.split("-").reverse().join("/")), "A validade anterior permanece visível após a recusa.");
    assert.deepEqual(calls.filter((call) => call.method === "PATCH").map((call) => call.body), [{ plate: "NOV6F66" }]);
  } finally { await page.close(); }
});

test("T-F08: falha ao atualizar conserva a lista anterior, avisa dados desatualizados e permite recuperar", async () => {
  let fails = false;
  server({ failLists: () => fails });
  const page = await mount("/cadastros/reboques?autorizacao=vencida");
  try {
    await openRow(page.container, "EXP1A11");
    fails = true;
    await click(button(page.container, /Renovar por 7 dias/));
    assert.equal(bodyRows(page.container).length, 1, "erro de atualização não apaga a última lista lida");
    assert.match(text(page.container), /Dados desatualizados/);
    fails = false;
    await click(button(page.container, /Tentar novamente/));
    assert.equal(bodyRows(page.container).length, 1);
    assert.doesNotMatch(text(page.container), /Dados desatualizados/);
  } finally { await page.close(); }
});

test("T-F09: recusa 403 ao atualizar retira os dados anteriores e não oferece cache como acesso", async () => {
  let status = 200;
  server({ listStatus: () => status });
  const page = await mount("/cadastros/reboques?autorizacao=vencida");
  try {
    await openRow(page.container, "EXP1A11");
    status = 403;
    await click(button(page.container, /Renovar por 7 dias/));
    assert.equal(bodyRows(page.container).length, 0, "recusa de leitura não conserva lista autorizada antes");
    assert.doesNotMatch(text(page.container), /EXP1A11/);
    assert.doesNotMatch(text(page.container), /Dados desatualizados/);
    assert.match(text(page.container), /Não foi possível carregar os reboques/);
  } finally { await page.close(); }
});

test("T-F10: troca de unidade com falha temporária não reutiliza lista do contexto anterior", async () => {
  let fails = false;
  server({ failLists: () => fails });
  const page = await mount();
  try {
    assert.equal(bodyRows(page.container).length, 4);
    fails = true;
    await page.changeBranch();
    assert.equal(bodyRows(page.container).length, 0, "contexto novo sem resposta não herda os dados anteriores");
    assert.doesNotMatch(text(page.container), /EXP1A11/);
  } finally { await page.close(); }
});

test("T-F11: fornecedor e pátio do detalhe vêm do DTO atual, mesmo se a lista estiver antiga", async () => {
  server({ detailParents: true });
  const page = await mount();
  try {
    await openRow(page.container, "EXP1A11");
    const detail = elements(page.container, (el) => hasClass(el, "pat-ab-detail-row"))[0];
    assert.ok(detail);
    assert.match(text(detail), /Prestador Atual/);
    assert.match(text(detail), /Pátio Atual/);
  } finally { await page.close(); }
});
