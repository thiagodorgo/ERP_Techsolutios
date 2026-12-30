import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M07-07 (07b/07c) — a tela "Documentos fiscais" real: filtro no endereço, total do servidor, 12 por página, relatório
// impresso e planilha do mesmo retrato, impressão de uma nota e emissões por dia. O servidor do teste filtra de verdade.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router-dom");
const { FiscalDocumentsPage } = await import("../src/modules/finance/pages/InvoicesPage");
const { appearanceStorageKey, writeScreenAppearance } = await import("../src/modules/appearance");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { chartPeriod, fiscalFilterQuery, readFiscalFilter, writeFiscalFilter } = await import("../src/modules/finance/fiscal-documents/fiscal-filter");
const { fiscalReportCsvRows } = await import("../src/modules/finance/fiscal-documents/fiscal-report");
const { adaptFiscalReport } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.adapter");
const { mostraAvisoForaDasConfirmadas } = await import("../src/modules/finance/fiscal-documents/components/fiscal-documents.shared");
const { buildSidebarNav, computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { buildCommandDestinations } = await import("../src/components/command-palette/logic");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

// --- O navegador do teste ---------------------------------------------------------------------------------------------
const tabs: { url: string | null; closed: boolean }[] = [];
const blobs: Blob[] = [];
const downloads: string[] = [];
let prints = 0;
const bodyClasses = new Set<string>();
Object.assign(dom.win, {
  open: () => {
    const tab = { url: null as string | null, closed: false };
    tabs.push(tab);
    return { opener: {}, document: { title: "", body: { textContent: "" } }, get closed() { return tab.closed; }, close: () => void (tab.closed = true), location: { replace: (url: string) => void (tab.url = url) } };
  },
  print: () => void (prints += 1),
  requestAnimationFrame: (fn: () => void) => globalThis.setTimeout(fn, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
});
Object.assign(dom.doc.body, { classList: { add: (name: string) => bodyClasses.add(name), remove: (name: string) => bodyClasses.delete(name) } });
URL.createObjectURL = ((blob: Blob) => `blob:arquivo-${blobs.push(blob)}`) as typeof URL.createObjectURL;
URL.revokeObjectURL = () => undefined;
const createElement = dom.doc.createElement.bind(dom.doc);
dom.doc.createElement = ((name: string) => {
  const el = createElement(name);
  if (name === "a") Object.assign(el, { click() { downloads.push((el as unknown as { download: string }).download); } });
  return el;
}) as typeof dom.doc.createElement;

// --- O servidor do teste ----------------------------------------------------------------------------------------------
const YARD_1 = "11111111-1111-4111-8111-111111111111";
const YARD_2 = "22222222-2222-4222-8222-222222222222";
const PROCESS = "33333333-3333-4333-8333-333333333333";
const STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "REJECTED", "CANCELLING", "CANCELLED"];
type Doc = { id: string; status: string; cents: number; number: string | null; issuedAt: string; plate: string; partyName: string; yardId: string; archived?: boolean };
let docs: Doc[] = [];
type Override = (url: URL) => Response | Promise<Response> | null;
let override: Override | undefined;
let calls: URL[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "FISCAL", reason, message: "x" } });
const amount = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
const sum = (rows: readonly Doc[]) => rows.reduce((total, row) => total + row.cents, 0);
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
const daysAgo = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const civil = (day: string) => day.split("-").reverse().join("/");
const doc = (id: string, over: Partial<Doc> = {}): Doc => ({ id, status: "CONFIRMED", cents: 25000, number: `2026/${id}`, issuedAt: `${daysAgo(1)}T15:00:00.000Z`, plate: "ABC1D23", partyName: "O. M.", yardId: YARD_1, ...over });

const wire = (row: Doc) => ({ id: row.id, processId: PROCESS, chargeId: `chg-${row.id}`, yardId: row.yardId, documentType: "NFSE", status: row.status, isStuck: false, totalAmount: amount(row.cents), currency: "BRL", recipientRole: "OWNER", number: row.number, issuedAt: row.issuedAt, plate: row.plate, partyName: row.partyName });

function matching(params: URLSearchParams) {
  const universe = docs.filter((row) => Boolean(row.archived) === (params.get("archived") === "true"));
  const [from, to, q] = [params.get("issued_from"), params.get("issued_to"), params.get("q")];
  const rows = universe.filter((row) => (!params.get("status") || row.status === params.get("status")) && (!params.get("yardId") || row.yardId === params.get("yardId")) && (!q || (row.number ?? "").includes(q)) && (!from || (row.issuedAt >= from && row.issuedAt <= to!)));
  return { universe, rows };
}

function answer(url: URL): Response {
  const { universe, rows } = matching(url.searchParams);
  if (url.pathname === "/fiscal/documents") {
    const [page, size] = [Number(url.searchParams.get("page")), Number(url.searchParams.get("pageSize"))];
    return json(200, { data: {
      items: rows.slice((page - 1) * size, page * size).map(wire), total_amount_cents: sum(rows),
      summary: { total: universe.length, byStatus: Object.fromEntries(STATUSES.map((status) => [status, universe.filter((row) => row.status === status).length])), stuck: 0, totalAmount: amount(sum(universe)) },
      filteredSummary: { stuck: 0, byStatus: Object.fromEntries(STATUSES.map((status) => {
        const group = rows.filter((row) => row.status === status);
        return [status, { count: group.length, totalAmount: amount(sum(group)) }];
      })) },
      pagination: { page, pageSize: size, totalItems: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / size)) },
    } });
  }
  if (url.pathname === "/fiscal/documents/report") {
    if (rows.length > 100) return refusal(422, "report_limit_exceeded");
    return json(200, { data: { filters: {}, generated_at: "2026-12-28T21:30:00.000Z", items: rows.map((row) => ({ ...wire(row), amount_cents: row.cents })), total_items: rows.length, total_amount_cents: sum(rows) } });
  }
  if (url.pathname === "/fiscal/documents/daily-summary") {
    const from = url.searchParams.get("issued_from")!.slice(0, 10);
    const to = new Date(Date.parse(url.searchParams.get("issued_to")!) - 86_400_000 / 2).toISOString().slice(0, 10);
    const days = [];
    for (let day = from; day <= to; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const own = rows.filter((row) => row.issuedAt.startsWith(day));
      days.push({ date: day, total_items: own.length, total_amount_cents: sum(own) });
    }
    return json(200, { data: { from, to, days, total_items: rows.length, total_amount_cents: sum(rows), previous: { from: "2026-01-01", to: "2026-01-30", total_items: 2, total_amount_cents: 1000 } } });
  }
  if (url.pathname.endsWith("/print")) return new Response("%PDF-1.4 nota", { status: 200, headers: { "content-type": "application/pdf" } });
  const one = docs.find((row) => url.pathname === `/fiscal/documents/${row.id}`);
  if (one) return json(200, { data: { ...wire(one), confirmedAt: null, cancelledAt: null, rejectionMessage: null, cancelReason: null, archivedAt: null } });
  return refusal(404, "not_found");
}

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
  calls.push(url);
  return (await override?.(url)) ?? answer(url);
}) as typeof fetch;

const at = (path: string) => calls.filter((url) => url.pathname === `/fiscal/documents${path}`);

// --- Montagem ---------------------------------------------------------------------------------------------------------
const READ = ["fiscal_documents:read"];
const EXPORT = [...READ, "reports:read", "reports:money:read", "reports:export"];
const organization = (tenantId: string, permissions: readonly string[]) => ({ tenantId, tenantName: `Organização ${tenantId}`, tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance"], scope: "tenant" });
const session = (userId: string, permissions: readonly string[]) => ({ ...mockSession, user: { ...mockSession.user, id: userId, roles: ["Financeiro" as never], permissions: [...permissions] } });

async function mount(query = "", permissions: readonly string[] = EXPORT) {
  dom.storage.clear();
  writeScreenAppearance(appearanceStorageKey("org-1", "pessoa-1"), "documentos-fiscais", "A");
  setStoredAuthSession(session("pessoa-1", permissions));
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(organization("org-1", permissions)));
  dom.intervals.length = 0;
  let search = "", navigate: ReturnType<typeof useNavigate>, setOrganization: (context: never) => void;
  function Capture() {
    search = useLocation().search;
    navigate = useNavigate();
    setOrganization = useTenantContext().setActiveContext as never;
    return null;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [`/finance/documentos-fiscais${query}`] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Capture), h(FiscalDocumentsPage)))))));
  await settle();
  return {
    container,
    search: () => new URLSearchParams(search),
    go: async (next: string) => { await act(async () => navigate(`/finance/documentos-fiscais${next}`)); await settle(); },
    toOrganization: (id: string) => act(async () => setOrganization(organization(id, permissions) as never)),
    toPerson: (id: string) => act(async () => { setStoredAuthSession(session(id, permissions)); }),
    toPermissions: (next: readonly string[]) => act(async () => { setStoredAuthSession(session("pessoa-1", next)); }),
    unmount: async () => { await act(async () => root.unmount()); if (container.parentNode) dom.doc.body.removeChild(container); },
  };
}

beforeEach(() => {
  docs = [];
  calls = [];
  override = undefined;
  tabs.length = blobs.length = downloads.length = 0;
  prints = 0;
});

const byLabel = (root: MiniDomNode, label: RegExp) => elements(root, (el) => ["button", "input"].includes(el.localName) && label.test(el.getAttribute("aria-label") ?? ""))[0];
const button = (root: MiniDomNode, label: RegExp) => elements(root, (el) => el.localName === "button" && label.test(text(el).trim()))[0];
const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
const total = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-total-filtrado")).map(text).join();
const sheet = () => elements(dom.doc.body, (el) => el.getAttribute("data-print") === "fiscal-report")[0];
const reportError = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-relatorio-erro")).map(text).join();
const locked = (root: MiniDomNode) => [/^Exportar a lista/, /^Imprimir o relatório/].map((label) => propsOf(byLabel(root, label)!).disabled);

async function click(el: MiniDomElement | undefined, wait = true) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  if (wait) await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
  await settle();
}
async function printed() {
  await act(async () => void dom.win.dispatchEvent({ type: "afterprint" }));
  await settle();
}

test("T-V1 12 por página e totais completos na apresentação única, inclusive com preferências gravadas", async () => {
  docs = Array.from({ length: 13 }, (_, index) => doc(String(index + 1), { cents: 1010 }));
  const view = await mount();
  try {
    for (const appearance of ["A", "B", "C"] as const) {
      await act(async () => void writeScreenAppearance(appearanceStorageKey("org-1", "pessoa-1"), "documentos-fiscais", appearance));
      await settle();
      const views = elements(view.container, (node) => node.hasAttribute("data-aparencia"));
      assert.deepEqual(views.map((node) => node.getAttribute("data-aparencia")), ["A"]);
      assert.equal(elements(view.container, (node) => node.getAttribute("data-aviso-desenho-unico") === "documentos-fiscais").length, appearance === "A" ? 0 : 1, `${appearance}: só quem tinha outro desenho é avisado`);
      assert.equal(rows(view.container).length, 12, appearance);
      const pager = elements(view.container, (el) => el.getAttribute("aria-label") === "Paginação da lista")[0]!;
      assert.deepEqual(elements(pager, (el) => el.localName === "option").map((el) => text(el).trim()), ["12"]);
      assert.match(text(pager), /1–12 de 13 notas/);
      assert.equal(total(view.container), "R$ 131,30", `${appearance}: 13 notas, não as 12 da página`);
      assert.deepEqual(elements(view.container, (el) => el.localName === "th").map((el) => text(el).trim()), ["Número", "Emissão", "Placa", "Nome", "Pátio", "Valor", "Situação", ""]);
      assert.match(text(view.container), /Emissões por dia/);
      assert.doesNotMatch(text(view.container), /Sem confirmação|Na fila de envio/, "situação que o servidor conta em outra não vira bloco zerado");
    }
    assert.equal(at("")[0]!.searchParams.get("pageSize"), "12");
    assert.equal(at("").length, 1, "trocar de aparência não relê");
    await click(button(view.container, /^Próxima$/));
    assert.equal(rows(view.container).length, 1);
    assert.equal(view.search().get("pagina"), "2");
    assert.equal(total(view.container), "R$ 131,30", "o total não muda com a página");
    docs = docs.slice(0, 5);
    for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
    await settle();
    assert.equal(rows(view.container).length, 5, "a página que sumiu leva à última que existe");
  } finally {
    await view.unmount();
  }
});

test("T-V1e e T-V1i: Todos inclui rejeitadas e o aviso depende da contagem do servidor", async () => {
  docs = [doc("1"), doc("2", { status: "REJECTED", cents: 6789 })];
  const view = await mount();
  try {
    const aviso = () => elements(view.container, (el) => el.hasAttribute("data-aviso-total")).map(text).join();
    assert.equal(at("")[0]!.searchParams.has("status"), false);
    assert.equal(rows(view.container).length, 2);
    assert.match(aviso(), /O total inclui canceladas, rejeitadas e em processamento/);
    assert.doesNotMatch(aviso(), /R\$/);
    await view.go("?busca=2026%2F1");
    const cards = elements(view.container, (el) => (el.getAttribute("aria-label") ?? "").startsWith("Notas fiscais:"));
    assert.match(cards[0]?.getAttribute("aria-label") ?? "", /^Notas fiscais: 1 —/);
    assert.equal(aviso(), "", "a rejeitada fora da busca não aciona o aviso");
    docs.push(doc("3", { yardId: YARD_2, cents: 90000 }));
    await view.go(`?situacao=emitidas&busca=2026%2F1&patio=${YARD_1}`);
    assert.equal(rows(view.container).length, 1);
    assert.equal(total(view.container), "R$ 250,00");
    const all = byLabel(view.container, /^Notas fiscais:/);
    const confirmed = byLabel(view.container, /^Emitidas:/);
    assert.match(all?.getAttribute("aria-label") ?? "", /^Notas fiscais: 1 —/, "total do recorte combinado");
    assert.match(confirmed?.getAttribute("aria-label") ?? "", /^Emitidas: 1 —/, "emitidas no recorte combinado");
    assert.match(text(all!), /R\$\s250,00/);
    assert.match(text(confirmed!), /R\$\s250,00/);
    assert.ok(byLabel(view.container, /^Rejeitadas: 0 —/));
    assert.equal(aviso(), "");
    assert.equal(at("").at(-1)!.searchParams.get("status"), "CONFIRMED");
    docs = [doc("1")];
    await view.go("");
    assert.equal(aviso(), "");
    assert.equal(mostraAvisoForaDasConfirmadas(null), true);
    assert.equal(mostraAvisoForaDasConfirmadas({ CANCELLED: { count: 1 } }), true);
  } finally {
    await view.unmount();
  }
});

test("T-V3b: a sidebar de produção põe Documentos fiscais em Gestão e usa a permissão da sessão", () => {
  const path = "/finance/documentos-fiscais";
  const visible = [{ path, status: "implemented" }];
  const hidden = computeHiddenNavPaths(visible, [path], READ);
  for (const role of ["Administrador", "Gestor Operacional", "Financeiro"]) {
    const items = buildSidebarNav([role], hidden).find((group) => group.label === "GESTÃO")!.items;
    assert.equal(items[items.findIndex((item) => item.path === "/finance/fechamento") + 1]?.path, path);
    const denied = computeHiddenNavPaths([], [path], READ);
    assert.ok(buildSidebarNav([role], denied).every((group) => group.items.every((item) => item.path !== path)));
  }
  for (const role of ["Estoque", "Supervisor", "Operação de Campo"]) {
    assert.ok(buildSidebarNav([role], hidden).every((group) => group.items.every((item) => item.path !== path)));
  }
  assert.ok(computeHiddenNavPaths(visible, [path], []).has(path));
  const effective = [...READ, "screen:finance.fiscalDocuments"];
  const destinations = (items: typeof visible) => buildCommandDestinations(
    ["Financeiro"], (permission) => effective.includes(permission),
    { permissions: effective, menu: { items, governedPaths: [path], enabledModules: ["finance"] } },
  );
  assert.ok(destinations(visible).some((item) => item.path === path));
  assert.ok(destinations([]).every((item) => item.path !== path));
});

test("T-V1 o filtro mora no endereço: recarregar mantém, valor desconhecido não chega ao servidor", async () => {
  docs = [doc("1"), doc("2", { status: "CANCELLED", yardId: YARD_2 })];
  const day = daysAgo(1);
  const view = await mount(`?situacao=canceladas&patio=${YARD_2}&de=${day}&ate=${day}&busca=2026&ordem=maior-valor`);
  try {
    const sent = Object.fromEntries(at("")[0]!.searchParams);
    assert.deepEqual(sent, { page: "1", pageSize: "12", status: "CANCELLED", yardId: YARD_2, q: "2026", issued_from: `${day}T03:00:00.000Z`, issued_to: new Date(Date.parse(`${day}T03:00:00Z`) + 86_399_999).toISOString(), sort: "amount_cents:desc" });
    assert.equal(rows(view.container).length, 1);
    await click(byLabel(view.container, /^Limpar o filtro/));
    assert.deepEqual(Object.fromEntries(view.search()), { ordem: "maior-valor" });
    assert.equal(rows(view.container).length, 2);
    await click(byLabel(view.container, /^Ordenar por Emissão/));
    assert.equal(at("").at(-1)!.searchParams.has("sort"), false, "emissão mais nova é a ordem padrão");
    await click(byLabel(view.container, /^Ordenar por Emissão/));
    assert.equal(at("").at(-1)!.searchParams.get("sort"), "issued_at:asc");
    await view.go("?situacao=INEXISTENTE&patio=x&de=2026-02-30&ate=ontem&pagina=-1&ordem=x");
    assert.deepEqual(Object.fromEntries(at("").at(-1)!.searchParams), { page: "1", pageSize: "12" });
  } finally {
    await view.unmount();
  }
});

test("T-V1 busca na barra lateral consulta o servidor e abre a nota certa", async () => {
  docs = [doc("71"), doc("82")];
  const view = await mount();
  try {
    assert.equal(elements(view.container, (el) => el.getAttribute("role") === "search").length, 0);
    const [match, ...other] = await findPaletteItems("82");
    assert.deepEqual(other, []);
    assert.match(match?.label ?? "", /82/);
    assert.equal(at("").at(-1)!.searchParams.get("q"), "82");
    await act(async () => match!.open());
    await settle();
    assert.equal(rows(view.container).length, 1);
    assert.equal(rows(view.container)[0]?.getAttribute("aria-expanded"), "true");
    assert.equal(view.search().get("busca"), "82");
    await click(byLabel(view.container, /^Limpar o filtro/));
    assert.equal(rows(view.container).length, 2);
  } finally {
    await view.unmount();
  }
  assert.deepEqual(await findPaletteItems("82"), []);
});

test("T-V1 busca lateral descarta resultado e seleção da organização anterior", async () => {
  docs = [doc("82")];
  const view = await mount();
  try {
    const [oldResult] = await findPaletteItems("82");
    let resolveSearch: ((response: Response) => void) | undefined;
    override = (url) => url.pathname === "/fiscal/documents" && url.searchParams.get("q") === "82"
      ? new Promise<Response>((resolve) => { resolveSearch = resolve; })
      : null;
    const pending = findPaletteItems("82");
    await settle();
    assert.ok(resolveSearch, "a busca pendente foi realmente enviada");
    await view.toOrganization("org-2");
    resolveSearch(answer(new URL("http://x/fiscal/documents?page=1&pageSize=12&q=82")));
    assert.deepEqual(await pending, []);
    const before = calls.length;
    await act(async () => oldResult!.open());
    assert.equal(calls.length, before);
    assert.equal(view.search().get("busca"), null);
  } finally {
    await view.unmount();
  }
});

test("T-V1 período pela metade avisa e não filtra", async () => {
  docs = [doc("71"), doc("82")];
  const view = await mount();
  try {
    await click(button(view.container, /^Filtrar$/));
    await type(byLabel(view.container, /^Início do período$/), daysAgo(3));
    assert.match(text(view.container), /Preencha as duas datas/);
    assert.equal(at("").at(-1)!.searchParams.has("issued_from"), false);
    await type(byLabel(view.container, /^Fim do período$/), daysAgo(5));
    assert.match(text(view.container), /inicial vem depois da final/);
    await type(byLabel(view.container, /^Fim do período$/), daysAgo(0));
    assert.equal(at("").at(-1)!.searchParams.get("issued_from"), `${daysAgo(3)}T03:00:00.000Z`);
  } finally {
    await view.unmount();
  }
});

test("T-IMP2 relatório: cabeçalho, colunas, linhas e totais do impresso, na ordem do sistema anterior; a planilha é o mesmo retrato", async () => {
  docs = [doc("1", { cents: 123456 }), doc("2", { cents: 1, number: null, plate: "=1+1", partyName: "@soma" }), doc("3", { status: "REJECTED" })];
  const day = daysAgo(1);
  const view = await mount(`?situacao=emitidas&de=${day}&ate=${day}`);
  try {
    await click(byLabel(view.container, /^Imprimir o relatório/));
    assert.equal(prints, 1);
    assert.ok(bodyClasses.has("dossie-printing"));
    const page = sheet()!;
    const cells = (tag: string) => elements(page, (el) => el.localName === tag).map(text);
    assert.match(text(page), /Organização org-1/);
    assert.deepEqual(cells("h1"), ["Relatório de Documentos Fiscais"]);
    assert.deepEqual(elements(page, (el) => el.hasAttribute("data-recorte")).map(text), ["Situação: Emitida", `Período: ${civil(day)}`, "Data e hora da impressão: 28/12/2026, 18:30"]);
    assert.deepEqual(cells("th"), ["Num. Nota", "Emissão", "Placa", "Nome", "Valor", "Status"]);
    assert.deepEqual(cells("td"), ["2026/1", civil(day), "ABC1D23", "O. M.", "R$ 1.234,56", "Emitida", "Sem número", civil(day), "=1+1", "@soma", "R$ 0,01", "Emitida"]);
    assert.deepEqual(elements(page, (el) => el.hasAttribute("data-total")).map(text), ["Quantidade de notas: 2", "Valor total: R$ 1.234,57"]);
    assert.deepEqual(locked(view.container), [true, true], "travado com a folha aberta");
    await printed();
    assert.equal(sheet(), undefined);
    assert.equal(bodyClasses.size, 0);

    await click(byLabel(view.container, /^Exportar a lista/));
    assert.equal(at("/report").length, 1, "a planilha sai do retrato que foi impresso");
    assert.deepEqual(downloads, ["documentos-fiscais-2026-12-28.csv"]);
    const csv = (await blobs.at(-1)!.text()).replace(/^\uFEFF/, "").split("\r\n");
    assert.deepEqual(csv, ["Relatório de Documentos Fiscais", "Organização org-1", "Situação;Emitida", `Período;${civil(day)}`, "Data e hora da impressão;28/12/2026, 18:30", "", "Num. Nota;Emissão;Placa;Nome;Valor;Status",
      `2026/1;${civil(day)};ABC1D23;O. M.;R$ 1.234,56;Emitida`, `Sem número;${civil(day)};'=1+1;'@soma;R$ 0,01;Emitida`, "", "Quantidade de notas;2", "Valor total;R$ 1.234,57"]);
    for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
    await settle();
    await click(byLabel(view.container, /^Exportar a lista/));
    assert.equal(at("/report").length, 2, "lista relida pede retrato novo");
  } finally {
    await view.unmount();
  }
});

test("T-V3 Exportar e Imprimir travam durante leitura, depois de falha, com a lista vazia; sem permissão não aparecem", async () => {
  docs = [doc("1"), doc("2", { status: "CANCELLED" })];
  const view = await mount();
  try {
    assert.deepEqual(locked(view.container), [false, false]);
    let release!: () => void;
    override = (url) => (url.pathname === "/fiscal/documents" ? new Promise((resolve) => (release = () => resolve(answer(url)))) : null);
    await view.go("?situacao=canceladas");
    assert.deepEqual(locked(view.container), [true, true], "leitura nova no ar");
    release();
    await settle();
    assert.deepEqual(locked(view.container), [false, false]);
    override = (url) => (url.pathname === "/fiscal/documents" ? refusal(500, "x") : null);
    for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
    await settle();
    assert.equal(rows(view.container).length, 1, "falha em segundo plano mantém a lista, desatualizada");
    assert.deepEqual(locked(view.container), [true, true], "lista desatualizada não vira relatório");
    await view.go("?situacao=emitidas");
    assert.match(text(view.container), /Não foi possível carregar as notas fiscais/, "a lista do filtro anterior não aparece como se fosse deste");
    assert.equal(rows(view.container).length, 0);
    assert.deepEqual(locked(view.container), [true, true], "depois de falha");
    override = undefined;
    await view.go("?situacao=rejeitadas");
    assert.deepEqual(locked(view.container), [true, true], "sem nota");
    assert.equal(at("/report").length, 0);
  } finally {
    await view.unmount();
  }
  const reader = await mount("", READ);
  try {
    assert.equal(byLabel(reader.container, /^Exportar a lista|^Imprimir o relatório/), undefined);
  } finally {
    await reader.unmount();
  }
});

test("T-V3 dois acionamentos de exportação disparam uma consulta e um download", async () => {
  docs = [doc("1")];
  const view = await mount();
  try {
    let release!: () => void;
    override = (url) => url.pathname === "/fiscal/documents/report" ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : null;
    const trigger = propsOf(byLabel(view.container, /^Exportar a lista/)!).onClick as () => void;
    await act(async () => {
      trigger();
      trigger();
    });
    assert.equal(at("/report").length, 1);
    await act(async () => release());
    await settle();
    assert.equal(downloads.length, 1);
  } finally {
    await view.unmount();
  }
});

test("T-V3 revogar exportação com o relatório pendente descarta a resposta", async () => {
  docs = [doc("1")];
  const view = await mount();
  try {
    let release!: () => void;
    override = (url) => url.pathname === "/fiscal/documents/report" ? new Promise((resolve) => { release = () => resolve(answer(url)); }) : null;
    await click(byLabel(view.container, /^Exportar a lista/), false);
    assert.equal(at("/report").length, 1);
    await view.toPermissions(READ);
    await act(async () => release());
    await settle();
    assert.equal(downloads.length, 0);
    assert.equal(byLabel(view.container, /^Exportar a lista/), undefined);
  } finally {
    await view.unmount();
  }
});

test("T-V3 relatório que não bate com a lista, passa do limite, vem quebrado ou é recusado: nada sai, e a tela diz o motivo", async () => {
  docs = [doc("1")];
  const cases: readonly [string, (url: URL) => Response, RegExp][] = [
    ["mudou", (url) => { docs = [doc("1"), doc("2")]; return answer(url); }, /mudaram enquanto o relatório era preparado/],
    ["limite", () => refusal(422, "report_limit_exceeded"), /até 100 notas/],
    ["proibido", () => refusal(403, "permission_required"), /não pode imprimir nem exportar/],
    ["queda", () => refusal(500, "x"), /nada foi gerado/],
    ["linha a menos", () => json(200, { data: { generated_at: "2026-12-28T21:30:00.000Z", items: [], total_items: 1, total_amount_cents: 25000 } }), /nada foi gerado/],
  ];
  for (const [name, response, expected] of cases) {
    docs = [doc("1")];
    override = (url) => (url.pathname.endsWith("/report") ? response(url) : null);
    const view = await mount();
    try {
      for (const label of [/^Imprimir o relatório/, /^Exportar a lista/]) {
        docs = [doc("1")];
        for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
        await settle();
        await click(byLabel(view.container, label));
        assert.match(reportError(view.container), expected, name);
        assert.equal(prints + downloads.length, 0, name);
        assert.equal(sheet(), undefined, name);
        assert.deepEqual(locked(view.container), [false, false], `${name}: dá para tentar de novo`);
      }
    } finally {
      await view.unmount();
    }
  }
  // Decisão D5 (b), plano B-LEG-M07-07: a tela usa os centavos calculados pelo servidor.
  const report = adaptFiscalReport({ data: { generated_at: "x", items: [{ ...wire(doc("1")), amount_cents: 1 }], total_items: 1, total_amount_cents: 2 } });
  assert.equal(report.totalAmountCents, 2);
});

test("T-V3 trocar o filtro, a organização ou sair com o relatório no ar descarta a resposta atrasada", async () => {
  docs = [doc("1"), doc("2", { status: "CANCELLED" })];
  for (const leave of ["filtro", "organização", "pessoa", "tela"] as const) {
    let release!: () => void;
    override = (url) => (url.pathname.endsWith("/report") ? new Promise((resolve) => (release = () => resolve(answer(url)))) : null);
    const view = await mount();
    try {
      await click(byLabel(view.container, /^Imprimir o relatório/));
      assert.match(text(view.container), /Preparando impressão/);
      if (leave === "filtro") await view.go("?situacao=canceladas");
      else if (leave === "organização") await view.toOrganization("org-2");
      else if (leave === "pessoa") await view.toPerson("pessoa-2");
      else await view.unmount();
      await settle();
      release();
      await settle();
      assert.equal(prints, 0, leave);
      assert.equal(sheet(), undefined, leave);
      if (leave !== "tela") assert.deepEqual(locked(view.container), [false, false], leave);
    } finally {
      await view.unmount();
    }
  }
});

test("T-V3 trocar de organização ou de pessoa: o filtro, a linha aberta e o processo de antes não são consultados nem ficam", async () => {
  docs = [doc("1", { yardId: YARD_2 })];
  for (const change of ["organização", "pessoa"] as const) {
    const view = await mount(`?patio=${YARD_2}&busca=2026&processId=${PROCESS}`);
    try {
      await click(rows(view.container)[0]);
      assert.equal(elements(view.container, (el) => el.hasAttribute("data-detalhe-de")).length, 1);
      calls = [];
      let release!: () => void;
      override = (url) => (url.pathname === "/fiscal/documents" ? new Promise((resolve) => (release = () => resolve(answer(url)))) : null);
      await (change === "organização" ? view.toOrganization("org-2") : view.toPerson("pessoa-2"));
      await settle();
      assert.equal(rows(view.container).length, 0, `${change}: nada do anterior enquanto a leitura nova não chega`);
      assert.deepEqual(calls.filter((url) => ["yardId", "q", "processId"].some((key) => url.searchParams.has(key))).map(String), [], change);
      assert.equal(view.search().toString(), "", change);
      release();
      await settle();
      assert.equal(rows(view.container).length, 1);
      assert.equal(elements(view.container, (el) => el.hasAttribute("data-detalhe-de")).length, 0, change);
      override = undefined;
      await view.go(`?patio=${YARD_2}`);
      assert.equal(at("").at(-1)!.searchParams.get("yardId"), YARD_2, "o filtro novo de quem entrou vale");
    } finally {
      override = undefined;
      await view.unmount();
    }
  }
});

test("T-V3 perder o acesso com a tela aberta esconde as notas", async () => {
  docs = [doc("1")];
  const view = await mount();
  try {
    override = (url) => (url.pathname === "/fiscal/documents" ? refusal(403, "screen_permission_required") : null);
    for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
    await settle();
    assert.match(text(view.container), /Acesso não permitido/);
    assert.equal(rows(view.container).length, 0);
    assert.equal(byLabel(view.container, /^Exportar a lista|^Imprimir o relatório/), undefined);
  } finally {
    await view.unmount();
  }
});

test("T-V1c Enter e Espaço abrem um detalhe por vez; Escape fecha", async () => {
  docs = [doc("1"), doc("2")];
  const view = await mount();
  try {
    const details = () => elements(view.container, (el) => el.hasAttribute("data-detalhe-de")).map((el) => el.getAttribute("data-detalhe-de"));
    const key = async (index: number, keyName: string) => {
      const handle = propsOf(rows(view.container)[index]!).onKeyDown as (event: { key: string; preventDefault: () => void }) => void;
      await act(async () => handle({ key: keyName, preventDefault() {} }));
      await settle();
    };
    const [first, second] = rows(view.container).map((row) => row.getAttribute("data-row-key"));
    assert.ok(rows(view.container).every((row) => elements(row, (el) => el.localName === "button").length === 0));
    await key(0, "Enter");
    assert.deepEqual(details(), [first]);
    await key(1, " ");
    assert.deepEqual(details(), [second]);
    await key(1, "Escape");
    assert.deepEqual(details(), []);
  } finally {
    await view.unmount();
  }
});

test("T-V1h link para o processo exige a mesma permissão do dossiê", async () => {
  docs = [doc("1")];
  const view = await mount("", READ);
  try {
    const link = () => elements(view.container, (el) => el.localName === "a" && text(el) === "Abrir a ficha do processo")[0];
    await click(rows(view.container)[0]);
    assert.equal(link(), undefined);
    assert.match(text(view.container), /Origem indisponível/);
    await view.toPermissions([...READ, "impound:read"]);
    assert.equal(link(), undefined, "uma linha da lista não substitui a origem do detalhe");
    override = (url) => url.pathname === "/fiscal/documents/1" ? json(200, { data: {
      ...wire(docs[0]!),
      origin: { processId: PROCESS, yardId: YARD_1, serviceDescription: "Guarda e remoção" },
    } }) : null;
    await click(rows(view.container)[0]);
    await click(rows(view.container)[0]);
    assert.match(text(view.container), /Guarda e remoção/);
    assert.equal(link()?.getAttribute("href"), `/patios/processos/${PROCESS}`);
  } finally {
    await view.unmount();
  }
});

test("T-IMP1 Imprimir uma nota: só emitida ou cancelada, pelo id dela, conferida depois dos bytes", async () => {
  const status = { ok: "CONFIRMED", can: "CANCELLED", rej: "REJECTED", proc: "PROCESSING" } as const;
  docs = Object.entries(status).map(([id, value]) => doc(id, { status: value }));
  const view = await mount();
  const action = () => elements(view.container, (el) => el.hasAttribute("data-imprimir-nota"));
  const open = (id: string) => click(rows(view.container).find((el) => el.getAttribute("data-row-key") === id));
  try {
    for (const [id, label] of [["ok", "Imprimir"], ["can", "Imprimir nota cancelada"], ["rej", null], ["proc", null]] as const) {
      await open(id);
      assert.deepEqual(action().map((el) => text(el).trim()), label ? [label] : [], id);
      if (label) {
        await click(action()[0]);
        assert.equal(at(`/${id}/print`).length, 1);
        assert.equal(tabs.at(-1)!.url, `blob:arquivo-${blobs.length}`);
      }
      await open(id);
    }
    await open("ok");
    override = (url) => url.pathname === "/fiscal/documents/ok"
      ? json(200, { data: { ...wire(docs[0]!), id: "outra-nota", confirmedAt: null, cancelledAt: null, rejectionMessage: null, cancelReason: null, archivedAt: null } })
      : null;
    await click(action()[0]);
    assert.deepEqual(tabs.at(-1), { url: null, closed: true }, "a mesma situação em outro documento não confirma a nota");
    override = (url) => {
      if (!url.pathname.endsWith("/print")) return null;
      docs = docs.map((row) => (row.id === "ok" ? { ...row, status: "CANCELLED" } : row));
      return answer(url);
    };
    await click(action()[0]);
    assert.deepEqual(tabs.at(-1), { url: null, closed: true }, "cancelada no meio do caminho não sai como nota comum");
    assert.match(text(view.container), /mudou enquanto era aberta/);
  } finally {
    await view.unmount();
  }
});

test("07c emissões por dia: clicar filtra a lista pelo dia, clicar de novo tira, e o gráfico segue nos 30 dias", async () => {
  docs = [doc("1"), doc("2", { issuedAt: `${daysAgo(4)}T15:00:00.000Z`, cents: 500 }), doc("3", { issuedAt: `${daysAgo(4)}T16:00:00.000Z`, status: "CANCELLED" })];
  const view = await mount();
  const chart = () => elements(view.container, (el) => el.getAttribute("class") === "fiscal-dias")[0]!;
  const day = () => byLabel(chart(), new RegExp(`^${civil(daysAgo(4))}: 2 notas, R\\$ 255,00`));
  try {
    assert.equal(elements(chart(), (el) => el.localName === "button").length, 30);
    assert.match(text(chart()), /3 notas · R\$ 505,00▲ 50% em quantidade · período anterior: 2 notas, R\$ 10,00/);
    await click(day());
    assert.deepEqual([view.search().get("de"), view.search().get("ate")], [daysAgo(4), daysAgo(4)]);
    assert.equal(rows(view.container).length, 2);
    assert.equal(total(view.container), "R$ 255,00");
    assert.equal(elements(chart(), (el) => el.localName === "button").length, 30);
    assert.equal(day()!.getAttribute("aria-pressed"), "true");
    await click(day());
    assert.equal(rows(view.container).length, 3);
    await click(button(view.container, /^Ver só as emitidas$/));
    assert.equal(at("/daily-summary").at(-1)!.searchParams.get("status"), "CONFIRMED", "o gráfico segue o filtro");
    assert.equal(elements(view.container, (el) => el.hasAttribute("data-aviso-total")).length, 0);
    override = (url) => (url.pathname.endsWith("/daily-summary") ? refusal(500, "x") : null);
    await view.go("?situacao=canceladas");
    assert.match(text(chart()), /Não foi possível carregar as emissões por dia/);
    assert.equal(rows(view.container).length, 1, "a falha do gráfico não derruba a lista");
    override = undefined;
    await click(button(chart(), /^Carregar de novo$/));
    assert.match(text(chart()), /1 nota · R\$ 250,00/);
  } finally {
    await view.unmount();
  }
});

test("regras puras: endereço ida e volta, dias do gráfico e fórmula na planilha", () => {
  const search = `?processId=${PROCESS}&situacao=rejeitadas&arquivadas=sim&de=2026-12-01&ate=2026-12-31&busca=a+b&ordem=menor-valor&pagina=3`;
  const { filter, page } = readFiscalFilter(search);
  assert.equal(page, 3);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(writeFiscalFilter(search, filter, page))), Object.fromEntries(new URLSearchParams(search)));
  assert.equal(fiscalFilterQuery({ ...filter, to: "2026-11-30" }, undefined).issuedFrom, undefined, "período invertido não filtra");
  const last = { from: "2026-11-29", to: "2026-12-28" };
  assert.deepEqual(chartPeriod({ from: "", to: "" }, "2026-12-28"), last);
  assert.deepEqual(chartPeriod({ from: "2026-12-10", to: "2026-12-10" }, "2026-12-28"), last);
  assert.deepEqual(chartPeriod({ from: "2026-06-30", to: "2026-06-30" }, "2026-12-28"), { from: "2026-06-01", to: "2026-06-30" });
  assert.deepEqual(chartPeriod({ from: "2026-09-01", to: "2026-12-01" }, "2026-12-28"), { from: "2026-09-01", to: "2026-12-01" });
  assert.equal(chartPeriod({ from: "2026-09-01", to: "2026-12-02" }, "2026-12-28"), null);
  assert.deepEqual(fiscalReportCsvRows({ organizationName: "", title: "R", scope: [], columns: ["=A", "-1", "+1", "@x", "ok"], rows: [], totals: [] })[3], ["'=A", "'-1", "'+1", "'@x", "ok"]);
});

test("P2 filtros avançados começam fechados e abrir ou fechar preserva o recorte", async () => {
  docs = [doc("1"), doc("2")];
  const view = await mount();
  const advanced = () => elements(view.container, (el) => el.getAttribute("id") === "filtros-avancados-fiscais");
  const toggle = () => button(view.container, /^Filtrar$/);
  try {
    assert.equal(toggle()?.getAttribute("aria-expanded"), "false");
    assert.equal(advanced().length, 0);
    assert.ok(button(view.container, /^Arquivadas$/));
    await click(toggle());
    assert.equal(toggle()?.getAttribute("aria-expanded"), "true");
    assert.equal(advanced().length, 1);
    assert.ok(byLabel(advanced()[0]!, /^Início do período$/));
    assert.ok(byLabel(advanced()[0]!, /^Fim do período$/));
    assert.doesNotMatch(text(advanced()[0]!), /Todos os pátios/);
    await click(toggle());
    assert.equal(advanced().length, 0);
    assert.equal(rows(view.container).length, 2);
    const releasedLink = () => elements(view.container, (el) => el.getAttribute("href") === "/patios/processos?aba=liberados");
    assert.equal(releasedLink().length, 0);
    await view.toPermissions([...READ, "impound:read"]);
    assert.equal(releasedLink().length, 1);
  } finally {
    await view.unmount();
  }
});
