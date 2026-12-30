import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));

const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { ApresentacoesPage } = await import("../src/modules/patios/presentations/pages/ApresentacoesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => { for (let index = 0; index < 7; index++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, []); });

const item = (id: string, plate: string, state = "OVERDUE", notificationStatus: "DUE" | "ISSUED" = "DUE") => ({
  id, processId: `${id}-process`, releaseId: null, dueAt: "2026-12-14T12:00:00.000Z", presentedAt: state === "PRESENTED" ? "2026-12-17T12:00:00.000Z" : null,
  voidedAt: state === "VOIDED" ? "2026-12-17T13:00:00.000Z" : null, voidReason: state === "VOIDED" ? "decisão registrada" : null, state,
  vehicle: { plate, brand: "Marca", model: "Modelo", color: "Cinza" }, notification: { id: `${id}-notification`, status: notificationStatus, issuedAt: notificationStatus === "ISSUED" ? "2026-12-16T12:00:00.000Z" : null, channel: "POSTAL", note: null },
});
const rows = [item("a", "AAA1A11"), item("b", "BBB2B22", "OPEN", "ISSUED")];
type Reply = (url: URL, count: number) => Response | Promise<Response>;
const calls: URL[] = [];
// O prazo se conta pela hora do servidor, que vem no cabeçalho Date de toda resposta.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", date: "Fri, 18 Dec 2026 12:00:00 GMT" } });
const defaultReply: Reply = (url) => {
  const size = url.searchParams.get("page_size");
  if (size !== "1") return json(200, { items: rows, total: 2 });
  const state = url.searchParams.get("state");
  const notified = url.searchParams.get("notified");
  const total = state === "OVERDUE" && notified === "false" ? 3 : state === "OVERDUE" ? 6 : state === "OPEN" ? 21 : state === "PRESENTED" ? 148 : 4;
  return json(200, { items: [], total });
};
let reply: Reply = defaultReply;

function seed() {
  dom.storage.clear(); calls.length = 0; dom.intervals.length = 0;
  const permissions = ["presentation:read", "impound:read"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização A", tenantStatus: "active", role: "Operação", permissions, enabledModules: ["patios"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL) => { const url = new URL(String(input), "http://localhost"); calls.push(url); return reply(url, calls.length); }) as typeof fetch;
}

async function mount(entry = "/patios/apresentacoes") {
  seed(); const container = dom.doc.body.appendChild(dom.doc.createElement("div")); const root = createRoot(container as unknown as Element);
  const LocationProbe = () => h("output", { "data-testid": "location" }, useLocation().search);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [entry] }, h(React.Fragment, null, h(LocationProbe), h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ApresentacoesPage))))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const button = (container: MiniDomNode, fragment: string) => elements(container, (el) => el.localName === "button" && text(el).includes(fragment))[0];
const rowsIn = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row"));
async function click(element: MiniDomElement | undefined) { assert.ok(element); const handler = propsOf(element).onClick as (() => void) | undefined; assert.equal(typeof handler, "function"); await act(async () => handler!()); await settle(); }
const locationSearch = (container: MiniDomNode) => text(elements(container, (el) => el.getAttribute("data-testid") === "location")[0]);

test("blocos e situações usam os cinco totais da rota de apresentações", async () => {
  const mounted = await mount();
  try {
    assert.equal(calls.length, 6, `chamadas=${calls.length}; tela=${text(mounted.container)}`);
    for (const [label, value] of [["Apresentação vencida", "6"], ["No prazo", "21"], ["Vencidas sem notificação", "3"], ["Apresentados", "148"]]) {
      const card = button(mounted.container, label);
      assert.ok(card, label);
      assert.ok(text(card).includes(value), `${label}: ${text(card)}`);
    }
    const annulled = elements(mounted.container, (el) => el.localName === "option" && el.getAttribute("value") === "anuladas")[0];
    assert.equal(text(annulled), "Anuladas (4)");
    for (const call of calls) assert.equal(call.pathname, "/api/v1/impound-presentations");
  } finally {
    await mounted.unmount();
  }
});

test("M05-08d T-F02 · bloco: clique filtra, marca aria-pressed, mostra o chip e o X limpa o filtro", async () => {
  const mounted = await mount(); try { await click(button(mounted.container, "Vencidas sem notificação")); const selected = button(mounted.container, "Vencidas sem notificação"); assert.equal(selected?.getAttribute("aria-pressed"), "true"); assert.match(text(mounted.container), /Filtro: Vencidas sem notificação emitida/); assert.ok(calls.some((url) => url.searchParams.get("notified") === "false" && url.searchParams.get("page_size") === "25")); await click(elements(mounted.container, (el) => el.localName === "button" && text(el).trim() === "✕")[0]); assert.doesNotMatch(text(mounted.container), /Filtro: Vencidas sem notificação emitida/); } finally { await mounted.unmount(); }
});

test("vencidas: URL inicial filtra no servidor e o botão X limpa para a página 1", async () => {
  reply = (url) => {
    if (url.searchParams.get("page_size") === "1") return json(200, { items: [], total: 1 });
    return url.searchParams.get("state") === "OVERDUE"
      ? json(200, { items: [item("overdue", "VEN1C23")], total: 1 })
      : json(200, { items: [item("general", "GER1A23", "OPEN", "ISSUED")], total: 1 });
  };
  const mounted = await mount("/patios/apresentacoes?bloco=vencidas&pagina=2");
  try {
    const selected = button(mounted.container, "Apresentação vencida");
    assert.equal(selected?.getAttribute("aria-pressed"), "true");
    assert.match(text(mounted.container), /Filtro: Apresentação vencida/);
    assert.match(text(mounted.container), /VEN1C23/);
    assert.doesNotMatch(text(mounted.container), /GER1A23/);
    assert.ok(calls.some((url) => url.searchParams.get("state") === "OVERDUE" && url.searchParams.get("page") === "2" && url.searchParams.get("page_size") === "25"));
    assert.equal(locationSearch(mounted.container), "?bloco=vencidas&pagina=2");

    const removeFilter = elements(
      mounted.container,
      (el) => el.localName === "button" && el.getAttribute("aria-label") === "Remover o filtro Apresentação vencida",
    )[0];
    await click(removeFilter);
    const listCall = calls.filter((url) => url.searchParams.get("page_size") === "25").at(-1);
    assert.equal(listCall?.searchParams.has("state"), false);
    assert.equal(listCall?.searchParams.get("page"), "1");
    assert.equal(locationSearch(mounted.container), "");
    assert.doesNotMatch(text(mounted.container), /Filtro: Apresentação vencida/);
    assert.match(text(mounted.container), /GER1A23/);

    await click(button(mounted.container, "Apresentação vencida"));
    const reselectedCall = calls.filter((url) => url.searchParams.get("page_size") === "25").at(-1);
    assert.equal(reselectedCall?.searchParams.get("state"), "OVERDUE");
    assert.equal(reselectedCall?.searchParams.get("page"), "1");
    assert.equal(locationSearch(mounted.container), "?bloco=vencidas");
  } finally { reply = defaultReply; await mounted.unmount(); }
});

test("vencidas: trocar da página 2 geral reinicia na página 1 sem resposta velha", async () => {
  let resolveOld!: (response: Response) => void;
  const oldResponse = new Promise<Response>((resolve) => { resolveOld = resolve; });
  reply = (url) => {
    if (url.searchParams.get("page_size") === "1") return json(200, { items: [], total: 1 });
    if (!url.searchParams.has("state")) return oldResponse;
    return json(200, { items: [item("overdue-new", "NEW3C33")], total: 1 });
  };
  const mounted = await mount("/patios/apresentacoes?pagina=2");
  await click(button(mounted.container, "Apresentação vencida"));
  const filteredCall = calls.filter((url) => url.searchParams.get("page_size") === "25" && url.searchParams.get("state") === "OVERDUE").at(-1);
  assert.equal(filteredCall?.searchParams.get("page"), "1");
  assert.equal(locationSearch(mounted.container), "?bloco=vencidas");
  resolveOld(json(200, { items: [item("old-general", "OLD2B22", "OPEN", "ISSUED")], total: 1 }));
  await settle();
  try {
    assert.match(text(mounted.container), /NEW3C33/);
    assert.doesNotMatch(text(mounted.container), /OLD2B22/);
  } finally { reply = defaultReply; await mounted.unmount(); }
});

test("M05-08d T-F03 · linha: clique, Enter e Espaço abrem o detalhe abaixo, Esc fecha e só um fica aberto", async () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const height = Number(/\n\.pat-ab-row \{ height: (\d+)px;/.exec(css)?.[1]);
  assert.ok(height > 0 && height <= 44, `linha de uma altura, até 44 px: ${height}`);
  const mounted = await mount(); try { const [first, second] = rowsIn(mounted.container); assert.ok(first && second); assert.equal(first.getAttribute("tabindex"), "0"); assert.equal(second.getAttribute("tabindex"), "0"); await click(first); assert.match(text(mounted.container), /Abrir o dossiê/); await click(second); const page = text(mounted.container); assert.ok(page.includes("BBB2B22")); assert.equal(elements(mounted.container, (el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-content")).length, 1); for (const [row, key] of [[second, "Enter"], [second, " "]] as const) { const handler = propsOf(row).onKeyDown as ((event: unknown) => void); await act(async () => handler({ key, preventDefault() {}, stopPropagation() {} })); await settle(); } const escapeHandler = propsOf(second).onKeyDown as ((event: unknown) => void); await act(async () => escapeHandler({ key: "Escape", preventDefault() {}, stopPropagation() {} })); await settle(); assert.equal(elements(mounted.container, (el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-content")).length, 0); } finally { await mounted.unmount(); }
});

test("lista: ordem do servidor preservada, prazo com data e texto relativo, linha sem botão", async () => {
  const mounted = await mount(); try { const page = text(mounted.container); assert.ok(page.indexOf("AAA1A11") < page.indexOf("BBB2B22")); assert.match(page, /14\/12\/2026 · vencida há/); for (const row of rowsIn(mounted.container)) assert.equal(elements(row, (el) => el.localName === "button").length, 0); } finally { await mounted.unmount(); }
});

test("M05-08d T-F04 · estados: 403 vira acesso não permitido, 500 vira erro com Tentar de novo e falha em segundo plano vira desatualizado", async () => {
  reply = () => json(403, { error: { code: "FORBIDDEN" } }); const forbidden = await mount(); try { assert.match(text(forbidden.container), /Acesso não permitido/); assert.doesNotMatch(text(forbidden.container), /Apresentação vencida/); assert.equal(elements(forbidden.container, (el) => el.getAttribute("data-state") === "forbidden").length, 1); } finally { await forbidden.unmount(); }
  reply = () => json(500, { error: { code: "ERROR" } }); const failed = await mount(); try { assert.match(text(failed.container), /Não foi possível carregar/); assert.ok(button(failed.container, "Tentar de novo")); assert.equal(elements(failed.container, (el) => el.getAttribute("data-state") === "error").length, 1); } finally { await failed.unmount(); }
  let healthy = true; reply = (url) => healthy ? (url.searchParams.get("page_size") === "1" ? json(200, { items: [], total: 1 }) : json(200, { items: rows, total: 2 })) : json(500, {}); const stale = await mount(); try { healthy = false; const timer = dom.intervals.find((entry) => entry.fn); assert.ok(timer?.fn); await act(async () => timer.fn!()); await settle(); assert.match(text(stale.container), /Dados desatualizados/); assert.match(text(stale.container), /AAA1A11/); } finally { await stale.unmount(); }
});

test("linguagem: vazio, vazio por filtro e nenhum termo técnico, campo indevido ou botão de escrita", async () => {
  reply = () => json(200, { items: [], total: 0 }); const mounted = await mount(); try { const page = text(mounted.container); assert.match(page, /Nenhum veículo a apresentar/); assert.doesNotMatch(page, /\b(?:OPEN|OVERDUE|PRESENTED|VOIDED|DUE|ISSUED|tenant|impound)\b|Registrar a apresentação|Anular com motivo|Proprietário|Oficina/); await click(button(mounted.container, "Apresentação vencida")); assert.match(text(mounted.container), /Nada neste filtro/); } finally { await mounted.unmount(); }
});

test("aviso: vencida sem emissão mostra o aviso e o link para Notificações", async () => {
  reply = (url) => url.searchParams.get("page_size") === "1" ? json(200, { items: [], total: 1 }) : json(200, { items: [item("a", "AAA1A11")], total: 1 }); const mounted = await mount(); try { await click(rowsIn(mounted.container)[0]); assert.match(text(mounted.container), /notificação de reapresentação vencida já está aberta/); const link = elements(mounted.container, (el) => el.localName === "a" && text(el).includes("Ir para a notificação"))[0]; assert.equal(link?.getAttribute("href"), "/patios/notificacoes?bloco=devidas"); } finally { await mounted.unmount(); }
});

test("corrida: resposta antiga não substitui o filtro novo nem a lista mais recente", async () => {
  let resolveOld!: (response: Response) => void;
  let resolveNew!: (response: Response) => void;
  const oldResponse = new Promise<Response>((resolve) => { resolveOld = resolve; });
  const newResponse = new Promise<Response>((resolve) => { resolveNew = resolve; });
  reply = (url) => {
    if (url.searchParams.get("page_size") === "1") return json(200, { items: [], total: 1 });
    if (url.searchParams.get("state") === "OVERDUE") return oldResponse;
    if (url.searchParams.get("state") === "OPEN") return newResponse;
    return json(200, { items: rows, total: 2 });
  };
  const mounted = await mount();
  try {
    await click(button(mounted.container, "Apresentação vencida"));
    await click(button(mounted.container, "No prazo"));
    resolveNew(json(200, { items: [item("new", "NEW1A11", "OPEN", "ISSUED")], total: 1 }));
    await settle();
    assert.match(text(mounted.container), /NEW1A11/);
    resolveOld(json(200, { items: [item("old", "OLD1A11")], total: 1 }));
    await settle();
    assert.match(text(mounted.container), /NEW1A11/);
    assert.doesNotMatch(text(mounted.container), /OLD1A11/);
    assert.match(text(mounted.container), /Filtro: No prazo/);
    assert.ok(text(button(mounted.container, "No prazo")).includes("1"));

    let rejectSuperseded!: (reason: Error) => void;
    let resolveLatest!: (response: Response) => void;
    const superseded = new Promise<Response>((_resolve, reject) => { rejectSuperseded = reject; });
    const latest = new Promise<Response>((resolve) => { resolveLatest = resolve; });
    reply = (url) => {
      if (url.searchParams.get("page_size") === "1") return json(200, { items: [], total: 1 });
      if (url.searchParams.get("state") === "OVERDUE") return superseded;
      if (url.searchParams.get("state") === "OPEN") return latest;
      return json(200, { items: rows, total: 2 });
    };
    await click(button(mounted.container, "Apresentação vencida"));
    await click(button(mounted.container, "No prazo"));
    resolveLatest(json(200, { items: [item("latest", "NEW2B22", "OPEN", "ISSUED")], total: 1 }));
    await settle();
    rejectSuperseded(new Error("resposta antiga"));
    await settle();
    assert.match(text(mounted.container), /NEW2B22/);
    assert.doesNotMatch(text(mounted.container), /Não foi possível carregar/);
    assert.match(text(mounted.container), /Filtro: No prazo/);
  } finally {
    await mounted.unmount();
  }
});
