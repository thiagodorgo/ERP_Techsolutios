import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, beforeEach } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => { consoleErrors.push(args.map(String).join(" ")); };

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Outlet, Route, Routes } = await import("react-router-dom");
const { NotificationEdictPage } = await import("../src/modules/notification-edict/pages/NotificationEdictPage");
const { NOTICE_EDICT_NAVIGATION, isReportNavigationVisible } = await import("../src/modules/navigation/report-navigation.access");
const { buildSidebarNav, MVP_NAV_PATHS } = await import("../src/layouts/appSidebarNav");
const { buildCommandDestinations } = await import("../src/components/command-palette/logic");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
type TenantContext = import("../src/modules/context/types").TenantContext;

const PATH = "/relatorios/edital-notificacao";
const KEY = "impound:notice_edict";
const SCREEN = "screen:reports.noticeEdict";
const h = React.createElement;
const act = (React as unknown as { act: (run: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => { for (let round = 0; round < 8; round += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

const row = (change: Record<string, unknown> = {}) => ({ occurrenceNumber: "DRV-001", owner: "Pessoa Um", creditor: "não se aplica", plate: "TST7B81", chassis: "9BWZZZ377VT004251", brand: "Ford", model: "Ka SE", color: "Prata", missingFields: [], ...change });
const MARK = "a".repeat(64);
const preview = (month: string, items: readonly unknown[], change: Record<string, unknown> = {}) => {
  const incompleteRows = items.filter((item) => (item as { missingFields: string[] }).missingFields.length > 0).length;
  return { data: { month, items, totalRecords: items.length, incompleteRows, hasIncompleteRequiredFields: incompleteRows > 0, previousMonthTotal: 7, conferenceMark: MARK, ...change } };
};
const INCOMPLETE = row({ occurrenceNumber: "DRV-002", plate: "DEM0X33", chassis: null, creditor: "Banco Exemplo", missingFields: ["chassi"] });
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const pdf = (name: string) => new Response("%PDF-1.4", { status: 200, headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}"` } });

let calls: string[] = [];
let answer: (url: string) => Response | Promise<Response>;
globalThis.fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); return answer(String(input)); }) as typeof fetch;

// O navegador recebe o arquivo por um link com `download`: é ali que o teste vê o que foi salvo.
const saved: string[] = [];
const createElement = dom.doc.createElement.bind(dom.doc);
dom.doc.createElement = (tag: string) => {
  const element = createElement(tag);
  if (tag === "a") Object.assign(element, { click: () => saved.push((element as unknown as { download: string }).download), remove: () => dom.doc.body.removeChild(element) });
  return element;
};
beforeEach(() => { calls = []; saved.length = 0; });
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo"); });

const CONTEXT: TenantContext = { tenantId: "org-a", tenantName: "Organização A", tenantStatus: "active", branchId: "fil-1", branchName: "Filial 1", role: "Gestor", permissions: [KEY, SCREEN], enabledModules: ["patios"], scope: "tenant" };
const session = (permissions: readonly string[] = [KEY, SCREEN], modules: readonly string[] = ["patios"]) => ({ backendRoles: ["manager"], permissions, menu: { items: [{ path: PATH, status: "implemented" }], governedPaths: [PATH], enabledModules: modules } });

let changeContext: (context: TenantContext) => void = () => undefined;
function Grab() { changeContext = useTenantContext().setActiveContext; return null; }

async function mount(options: { permissions?: readonly string[]; modules?: readonly string[]; entry?: string; navigationLoading?: boolean } = {}) {
  const permissions = options.permissions ?? [KEY, SCREEN];
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ ...CONTEXT, permissions }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const context = { reportSession: session(permissions, options.modules), navigationLoading: options.navigationLoading ?? false };
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [options.entry ?? `${PATH}?mes=2026-11`] },
      h(AuthProvider, null, h(TenantProvider, null, h(Grab), h(PermissionProvider, null,
        h(Routes, null, h(Route, { element: h(Outlet, { context }) }, h(Route, { path: PATH, element: h(NotificationEdictPage) }))))))) as never);
  });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const find = (root: MiniDomElement, match: (el: MiniDomElement) => boolean) => elements(root, match)[0];
const button = (root: MiniDomElement, name: RegExp) => find(root, (el) => el.localName === "button" && name.test(el.getAttribute("aria-label") ?? text(el)))!;
const click = (el: MiniDomElement) => act(async () => { (propsOf(el).onClick as (event: unknown) => void)({ target: el, currentTarget: el }); });
const dialog = (root: MiniDomElement) => find(root, (el) => el.getAttribute("role") === "dialog");
const rows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null);
const state = (root: MiniDomElement, name: string) => find(root, (el) => el.getAttribute("data-state") === name);
const deferred = () => { let resolve!: (value: Response) => void; const promise = new Promise<Response>((done) => { resolve = done; }); return { promise, resolve }; };
const pdfCalls = () => calls.filter((url) => url.includes("/pdf"));

test("T-13 os cinco estados: carregando, vazio, erro, sem acesso e desatualizado", async () => {
  const wait = deferred();
  answer = () => wait.promise;
  const page = await mount();
  assert.match(serialize(page.container), /pat-skel/);
  assert.equal(rows(page.container).length, 0);
  const reason = (root: MiniDomElement) => String(propsOf(button(root, /Conferir e baixar/)).title);
  const reasons = [reason(page.container)];
  await act(async () => wait.resolve(json(200, preview("2026-11", [row()]))));
  await settle();
  assert.equal(rows(page.container).length, 1);

  answer = () => json(500, { error: { code: "X", message: "x" } });
  await click(button(page.container, /^\s*Atualizar$/));
  await settle();
  assert.match(text(state(page.container, "stale")!), /Dados desatualizados/);
  assert.equal(rows(page.container).length, 1, "a lista boa continua à vista");
  await page.unmount();

  const failed = await mount();
  assert.ok(state(failed.container, "error"));
  answer = () => json(200, preview("2026-11", []));
  await click(button(failed.container, /Tentar novamente/));
  await settle();
  assert.match(text(state(failed.container, "empty")!), /Nenhum veículo no edital de novembro de 2026/);
  assert.equal(propsOf(button(failed.container, /Conferir e baixar/)).disabled, true);
  reasons.push(reason(failed.container));
  assert.match(reasons[1]!, /^Não há edital/);

  answer = () => json(500, { error: { code: "X", message: "x" } });
  await click(button(failed.container, /^\s*Atualizar$/));
  await settle();
  assert.ok(state(failed.container, "error"), "falha depois de um mês vazio é erro");
  assert.equal(state(failed.container, "empty"), undefined);
  assert.equal(state(failed.container, "stale"), undefined);
  assert.doesNotMatch(text(failed.container), /Nenhum veículo/, "a ausência antiga não fica à vista");
  reasons.push(reason(failed.container));
  assert.equal(new Set(reasons).size, 3, `carregando, vazio e erro explicam o botão com textos próprios: ${reasons.join(" | ")}`);
  await failed.unmount();

  answer = () => json(403, { error: { code: "FORBIDDEN", message: "x" } });
  const refused = await mount();
  assert.match(text(state(refused.container, "forbidden")!), /Acesso não permitido/);
  assert.equal(/pat-kpi/.test(serialize(refused.container)), false, "indicador em tela sem acesso");
  await refused.unmount();

  answer = () => json(200, preview("2026-11", [row()], { totalRecords: 9 }));
  const short = await mount();
  assert.ok(state(short.container, "error"), "lista menor que o total é erro, nunca lista incompleta");
  await short.unmount();
});

test("T-14 uma consulta por mês, os números do servidor e um arquivo por pedido", async () => {
  const file = deferred();
  answer = (url) => (url.includes("/pdf") ? file.promise : json(200, preview("2026-11", [row(), row({ occurrenceNumber: "DRV-009", plate: "TST0A11" })], { previousMonthTotal: 5 })));
  const page = await mount();
  assert.deepEqual(calls.map((url) => url.replace(/^.*\/api\/v1/, "")), ["/reports/notification-edicts/monthly?month=2026-11"]);
  assert.match(text(button(page.container, /^No edital/)), /2/);
  assert.match(text(button(page.container, /^Mês anterior/)), /5/);
  await click(button(page.container, /Conferir e baixar/));
  const download = button(dialog(page.container)!, /Baixar PDF/);
  const onClick = propsOf(download).onClick as (event: unknown) => void;
  await act(async () => { onClick({}); onClick({}); });
  assert.equal(pdfCalls().length, 1, "clique duplo pede um arquivo só");
  await act(async () => file.resolve(pdf("edital-2026-11.pdf")));
  await settle();
  assert.deepEqual(saved, ["edital-2026-11.pdf"]);
  answer = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  await click(button(dialog(page.container)!, /Baixar PDF/));
  await settle();
  assert.equal(saved.length, 1, "resposta que não é PDF não vira arquivo");
  assert.match(text(find(dialog(page.container)!, (el) => el.getAttribute("role") === "alert")!), /Não foi possível baixar/);
  await page.unmount();
});

test("T-14c resposta atrasada de outra organização ou pátio não aparece nem baixa", async () => {
  const oldList = deferred();
  answer = () => oldList.promise;
  const page = await mount();
  answer = (url) => (url.includes("/pdf") ? file.promise : json(200, preview("2026-11", [row({ owner: "Pessoa da B", occurrenceNumber: "DRV-B" })])));
  const file = deferred();
  await act(async () => changeContext({ ...CONTEXT, tenantId: "org-b", tenantName: "Organização B" }));
  await settle();
  await act(async () => oldList.resolve(json(200, preview("2026-11", [row({ owner: "Pessoa da A" })]))));
  await settle();
  assert.match(text(page.container), /Pessoa da B/);
  assert.doesNotMatch(text(page.container), /Pessoa da A/);

  await click(button(page.container, /Conferir e baixar/));
  await click(button(dialog(page.container)!, /Baixar PDF/));
  await act(async () => changeContext({ ...CONTEXT, tenantId: "org-b", branchId: "fil-2" }));
  await settle();
  assert.equal(dialog(page.container), undefined, "a janela do pátio anterior fecha");
  await act(async () => file.resolve(pdf("edital-2026-11.pdf")));
  await settle();
  assert.equal(pdfCalls().length, 1);
  assert.deepEqual(saved, [], "PDF pedido no pátio anterior não é salvo");
  await page.unmount();
});

test("T-15 incompletos bloqueiam o PDF, comparação e filtros clicáveis", async () => {
  answer = (url) => (url.includes("/pdf") ? json(422, { error: { code: "NOTICE_EDICT_INCOMPLETE", reason: "incomplete_rows", message: "x", incompleteRows: 1 } }) : json(200, preview("2026-11", [row(), INCOMPLETE])));
  const page = await mount();
  assert.match(text(button(page.container, /^No edital/)), /5 a menos que no mês anterior/);
  await click(button(page.container, /^Com dados faltando/));
  assert.equal(button(page.container, /^Com dados faltando/).getAttribute("aria-pressed"), "true");
  assert.deepEqual(rows(page.container).map((el) => /DEM0X33/.test(text(el))), [true]);
  assert.match(serialize(page.container), /data-filtro-ativo/);
  await click(button(page.container, /Limpar filtro/));
  assert.equal(rows(page.container).length, 2);
  await click(button(page.container, /^Ordenar por Placa/));
  assert.match(text(rows(page.container)[0]!), /DEM0X33/, "ordenar pela placa");
  await click(button(page.container, /^Chassi: 1/));
  assert.equal(rows(page.container).length, 1);

  const line = rows(page.container)[0]!;
  assert.equal(elements(line, (el) => el.localName === "button").length, 0, "linha sem botão");
  await click(line);
  assert.match(text(page.container), /Falta: Chassi/);
  assert.equal(elements(page.container, (el) => el.localName === "a").length, 0, "sem acesso ao processo, sem o caminho");

  await click(button(page.container, /Conferir e baixar/));
  const janela = dialog(page.container)!;
  assert.equal(propsOf(button(janela, /Baixar PDF/)).disabled, true);
  assert.match(text(janela), /1 veículo com dados faltando/);
  await page.unmount();

  // O cadastro mudou depois da prévia: o servidor recusa e a tela relê a lista.
  let reads = 0;
  answer = (url) => {
    if (url.includes("/pdf")) return json(422, { error: { code: "NOTICE_EDICT_INCOMPLETE", reason: "incomplete_rows", message: "x", incompleteRows: 1 } });
    reads += 1;
    return json(200, preview("2026-11", reads === 1 ? [row()] : [INCOMPLETE]));
  };
  const changed = await mount();
  await click(button(changed.container, /Conferir e baixar/));
  await click(button(dialog(changed.container)!, /Baixar PDF/));
  await settle();
  assert.equal(reads, 2);
  assert.deepEqual(saved, []);
  assert.equal(propsOf(button(dialog(changed.container)!, /Baixar PDF/)).disabled, true);
  await changed.unmount();
});

test("T-14d relação que mudou depois da conferência: nenhum arquivo, lista nova e nova conferência", async () => {
  const NEW = "b".repeat(64);
  const refused = () => json(409, { error: { code: "NOTICE_EDICT_CHANGED", reason: "changed_after_conference", message: "x" } });
  const reload = deferred();
  let reads = 0;
  answer = (url) => {
    if (url.includes("/pdf")) return url.endsWith(`conference_mark=${NEW}`) ? pdf("edital-2026-11.pdf") : refused();
    reads += 1;
    return reads === 1 ? json(200, preview("2026-11", [row(), row({ plate: "TST0A11" })])) : reload.promise;
  };
  const page = await mount();
  await click(button(page.container, /Conferir e baixar/));
  await click(button(dialog(page.container)!, /Baixar PDF/));
  await settle();
  assert.match(pdfCalls()[0]!, new RegExp(`conference_mark=${MARK}$`), "vai a marca do que está à vista");
  assert.equal(propsOf(button(dialog(page.container)!, /Gerando/)).disabled, true, "sem lista nova não há novo pedido");
  await act(async () => reload.resolve(json(200, preview("2026-11", [row()], { conferenceMark: NEW }))));
  await settle();
  assert.deepEqual(saved, []);
  const janela = dialog(page.container)!;
  assert.match(text(find(janela, (el) => el.getAttribute("role") === "alert")!), /A relação mudou depois da conferência.*confira de novo/);
  assert.doesNotMatch(text(janela), /TST0A11/, "a janela mostra a relação nova");
  await click(button(janela, /Baixar PDF/));
  await settle();
  assert.deepEqual(saved, ["edital-2026-11.pdf"], "conferida de novo, baixa");
  assert.equal(find(dialog(page.container)!, (el) => el.getAttribute("role") === "alert"), undefined);
  await page.unmount();

  // O mês ficou vazio: a janela fecha e o aviso continua à vista na página.
  reads = 0;
  answer = (url) => (url.includes("/pdf") ? refused() : json(200, preview("2026-11", reads++ ? [] : [row()])));
  const emptied = await mount();
  await click(button(emptied.container, /Conferir e baixar/));
  await click(button(dialog(emptied.container)!, /Baixar PDF/));
  await settle();
  assert.equal(dialog(emptied.container), undefined);
  assert.match(text(find(emptied.container, (el) => el.getAttribute("role") === "alert")!), /A relação mudou depois da conferência/);
  await emptied.unmount();

  // A releitura falhou: a mensagem não diz que a lista foi atualizada.
  reads = 0;
  answer = (url) => (url.includes("/pdf") ? refused() : reads++ ? json(500, { error: { code: "X", message: "x" } }) : json(200, preview("2026-11", [row()])));
  const failed = await mount();
  await click(button(failed.container, /Conferir e baixar/));
  await click(button(dialog(failed.container)!, /Baixar PDF/));
  await settle();
  assert.match(text(find(dialog(failed.container)!, (el) => el.getAttribute("role") === "alert")!), /não pôde ser atualizada/);
  await failed.unmount();
  assert.equal(saved.length, 1);
});

test("T-15b mês anterior leva ao mês anterior e o seletor consulta o mês escolhido", async () => {
  answer = (url) => json(200, preview(/month=([\d-]+)/.exec(url)![1]!, [row()]));
  const page = await mount({ entry: `${PATH}?mes=2026-01` });
  await click(button(page.container, /^Mês anterior/));
  await settle();
  assert.match(calls.at(-1)!, /month=2025-12$/);
  const month = find(page.container, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Mês")!;
  await act(async () => { (propsOf(month).onChange as (event: unknown) => void)({ target: { value: "03" } }); });
  await settle();
  assert.match(calls.at(-1)!, /month=2025-03$/);
  await page.unmount();
});

test("T-16 a janela traz as colunas do edital na ordem, o total e as ações fora da área que rola", async () => {
  answer = () => json(200, preview("2026-11", [row(), row({ plate: "TST0A11" })]));
  const page = await mount();
  await click(button(page.container, /Conferir e baixar/));
  const janela = dialog(page.container)!;
  assert.match(janela.getAttribute("class")!, /ui-modal--lg/);
  assert.deepEqual(elements(janela, (el) => el.localName === "th").map(text), ["Registro de Ocorrência", "Proprietário", "Agente Financeiro / Arrendatário / Credor", "Placa", "Chassi", "Marca", "Modelo", "Cor"]);
  assert.match(text(find(janela, (el) => el.localName === "tfoot")!), /Total: 2 veículos/);
  const scroll = find(janela, (el) => el.getAttribute("class") === "edital-janela__lista")!;
  assert.equal(elements(scroll, (el) => el.localName === "button").length, 0);
  assert.ok(button(janela, /Baixar PDF/));
  const escape = find(page.container, (el) => el.getAttribute("data-edital-janela") !== null)!;
  await act(async () => { (propsOf(escape).onKeyDown as (event: unknown) => void)({ key: "Escape", stopPropagation() {}, preventDefault() {} }); });
  assert.equal(dialog(page.container), undefined);
  await page.unmount();
});

test("T-17 uma aparência, uma camada de dados e nenhum termo técnico", async () => {
  const source = readFileSync(new URL("../src/modules/notification-edict/pages/NotificationEdictPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /useScreenAppearance|apiRequest|apiBlobRequest|\bfetch\(/);
  answer = () => json(200, preview("2026-11", [row(), INCOMPLETE]));
  const page = await mount();
  assert.doesNotMatch(serialize(page.container).replace(/data-(screen|alvo)="[^"]*"/g, ""), /tenant|impound:|missingFields|\bchassis\b|\bowner\b/i);
  await page.unmount();
});

test("T-18 a permissão do servidor molda menu, Ctrl+K e rota", async () => {
  const visible = (permissions: readonly string[], modules?: readonly string[]) => isReportNavigationVisible(session(permissions, modules), NOTICE_EDICT_NAVIGATION);
  assert.equal(visible([KEY, SCREEN]), true);
  assert.equal(visible([]), false);
  assert.equal(visible([KEY]), false, "falta a chave da tela");
  assert.equal(visible([SCREEN]), false, "a chave da tela sozinha não abre");
  const unlisted = { ...session(), menu: { items: [], governedPaths: [PATH], enabledModules: ["patios"] } };
  assert.equal(isReportNavigationVisible(unlisted, NOTICE_EDICT_NAVIGATION), false, "o menu do servidor não oferece");
  assert.equal(visible([KEY, SCREEN], ["finance"]), false, "módulo Pátios desligado");
  assert.equal(isReportNavigationVisible(undefined, NOTICE_EDICT_NAVIGATION), false);
  assert.equal(MVP_NAV_PATHS.has(PATH), true);
  for (const role of ["tenant_admin", "manager", "operator", "finance", "auditor", "platform_admin"]) {
    const inMenu = (permissions: readonly string[]) => buildSidebarNav([role], new Set(), null, [], { ...session(permissions), backendRoles: [role] }).flatMap((group) => group.items).filter((item) => item.path === PATH).length;
    assert.equal(inMenu([KEY, SCREEN]), 1, `${role} com a permissão`);
    assert.equal(inMenu([]), 0, `${role} sem a permissão`);
    const found = (permissions: readonly string[]) => buildCommandDestinations([role], () => true, { ...session(permissions), backendRoles: [role] }).some((item) => item.path === PATH);
    assert.equal(found([KEY, SCREEN]), true, role);
    assert.equal(found([]), false, role);
  }

  answer = () => json(200, preview("2026-11", [row()]));
  for (const options of [{ permissions: ["impound:read", "impound:notify"] }, { permissions: [KEY] }, { modules: [] }]) {
    calls = [];
    const page = await mount(options);
    assert.match(text(page.container), /Acesso não permitido/);
    assert.equal(calls.some((url) => url.includes("notification-edicts")), false, "sem acesso não há consulta");
    await page.unmount();
  }
  const waiting = await mount({ navigationLoading: true });
  assert.equal(text(waiting.container), "");
  await waiting.unmount();

  const linked = await mount({ permissions: [KEY, SCREEN, "impound:read"] });
  await click(rows(linked.container)[0]!);
  assert.equal(find(linked.container, (el) => el.localName === "a")!.getAttribute("href"), "/patios/processos?q=TST7B81");
  await linked.unmount();

  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/relatorios\/edital-notificacao"\s+element=\{<NotificationEdictPage \/>\}/);
});
