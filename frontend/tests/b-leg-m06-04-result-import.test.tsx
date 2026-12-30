import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { LeiloesViewModel } from "../src/modules/patios/auction/pages/views/leiloes.view-model";
import { adaptAuctionEventList } from "../src/modules/patios/auction/auction.adapter";
import { AUCTION_EVENTS } from "./helpers/leiloes-aparencias.fixture";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { EventDetail } = await import("../src/modules/patios/auction/pages/views/leiloes.shared");
const { EventResultImport } = await import("../src/modules/patios/auction/components/EventResultImport");
const { previewResultFile, adaptResultImportReceipt } = await import("../src/modules/patios/auction/auction-result-import");
const { parseCsv } = await import("../../src/infra/csv");
const { createElement } = React;
const act = (React as unknown as { act(callback: () => unknown): Promise<void> }).act;
const permissions = ["screen:patios.auctions", "auction:record_result", "impound:transition"];

const item = adaptAuctionEventList({ items: AUCTION_EVENTS, total: 3 }).items[0]!;
const noop = () => {};
function detail(allowed: boolean, cancelled = false) {
  const model = {
    today: "2026-12-30", detail: null, openId: item.id,
    access: { manage: false, sendLot: false },
    envio: { status: "ready", dispatches: [], notice: null, stale: false, onRetry: noop },
    lotAccess: { context: { tenantId: "org-ficticia", permissions: allowed ? ["screen:patios.auctions", "auction:record_result", "impound:transition"] : [] }, canRecordResult: allowed, canWithdraw: false, onChanged: noop },
    onMoreLots: noop, onRetryLots: noop,
  } as unknown as LeiloesViewModel;
  return renderToStaticMarkup(createElement(EventDetail, { model, item: cancelled ? { ...item, status: "CANCELLED" } : item }));
}

test("T-04B-IMPORT-01: detalhe oferece o arquivo somente com a autoridade do resultado e evento ativo", () => {
  assert.match(detail(true), /Importar resultados/);
  assert.doesNotMatch(detail(false), /Importar resultados|type="file"/);
  assert.doesNotMatch(detail(true, true), /Importar resultados|type="file"/);
});

const csv = "lot_id,outcome,round_number,sold_amount,winner_ref,sale_note_reference\r\nlote-ficticio,SOLD,1,120.50,pessoa-ficticia,nota-ficticia\r\n";
const answer = (data: unknown, status = 201) => new Response(JSON.stringify({ data }), { status, headers: { "content-type": "application/json" } });
const receipt = {
  row_count: 3, applied_count: 1, replayed_count: 1, rejected_count: 1, created: true,
  rows: [{ row: 2, status: "APPLIED" }, { row: 3, status: "REPLAYED" }, { row: 4, status: "REJECTED", code: "LOT_NOT_IN_EVENT", reason: "internal path secret" }],
};

async function mount(t: TestContext) {
  const container = dom.doc.createElement("div"); dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); });
  let changed = 0;
  const render = async (tenantId = "org-ficticia", keys = permissions) => act(async () => root.render(createElement(EventResultImport, {
    eventId: "evento-ficticio", access: { context: { tenantId, permissions: keys as never }, canRecordResult: true, canWithdraw: false, onChanged: () => { changed++; } },
  })));
  await render();
  const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => { const el = button(label); assert.ok(el, label); await act(async () => el.click()); };
  const upload = async (content: string, textPromise?: Promise<string>) => {
    const input = elements(container, (el) => el.localName === "input" && propsOf(el).type === "file")[0]; assert.ok(input);
    const handler = propsOf(input).onChange as (event: unknown) => void;
    await act(async () => handler({ currentTarget: { files: [{ name: "resultados.csv", size: content.length, text: () => textPromise ?? Promise.resolve(content) }] } }));
  };
  const confirm = async () => {
    const checkbox = elements(container, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0]; assert.ok(checkbox);
    await act(async () => (propsOf(checkbox).onChange as (event: unknown) => void)({ currentTarget: { checked: true } }));
  };
  return { container, button, click, upload, confirm, render, changed: () => changed };
}

test("T-04B-IMPORT-02: prévia não grava; confirmação envia os mesmos bytes e mostra todos os recibos", async (t) => {
  const writes: { path: string; body: unknown }[] = [];
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    writes.push({ path: String(input), body: JSON.parse(String(init?.body)) });
    return new Promise<Response>((resolve) => { finish = resolve; });
  });
  const view = await mount(t);
  await view.click("Importar resultados");
  await view.upload(csv);
  assert.match(text(view.container), /Prévia: 1 linha/);
  assert.equal(propsOf(view.button("Confirmar importação")!).disabled, true);
  assert.equal(writes.length, 0);
  await view.confirm();
  await view.click("Confirmar importação");
  assert.equal(writes.length, 1);
  assert.ok(writes[0]!.path.endsWith("/auction-events/evento-ficticio/result-import"));
  assert.deepEqual(writes[0]!.body, { file_name: "resultados.csv", content: csv });
  assert.equal(view.changed(), 0);
  await act(async () => finish(answer(receipt)));
  assert.match(text(view.container), /1 registrada.*1 já registrada.*1 recusada.*0 a conferir/);
  assert.match(text(view.container), /O veículo não está no lote ativo deste leilão/);
  assert.doesNotMatch(text(view.container), /internal path secret|APPLIED|REPLAYED|REJECTED/);
  assert.equal(view.changed(), 1);
});

test("T-04B-IMPORT-03: resultado com retorno pausado fica sem envio e sem ação de confirmar", async (t) => {
  const calls: unknown[] = []; t.mock.method(globalThis, "fetch", async (...args: unknown[]) => { calls.push(args); return answer(receipt); });
  const view = await mount(t); await view.click("Importar resultados");
  await view.upload(csv.replace("SOLD", "NO_PAYMENT"));
  assert.match(text(view.container), /Retorno à custódia pausado/);
  assert.equal(view.button("Confirmar importação"), undefined);
  assert.equal(calls.length, 0);
});

test("T-04B-IMPORT-04: permissão retirada esconde entrada; resposta antiga não confirma na nova organização", async (t) => {
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { finish = resolve; }));
  const view = await mount(t); await view.click("Importar resultados"); await view.upload(csv); await view.confirm(); await view.click("Confirmar importação");
  await view.render("outra-org");
  await act(async () => finish(answer(receipt)));
  assert.doesNotMatch(text(view.container), /Recibo da importação/);
  assert.equal(view.changed(), 0);
  for (const missing of permissions) {
    await view.render("outra-org", permissions.filter((key) => key !== missing));
    assert.equal(view.button("Importar resultados"), undefined);
    assert.equal(elements(view.container, (el) => el.localName === "input").length, 0);
  }
});

test("T-04B-IMPORT-05: 403 não oferece reenvio; erro de conexão não reenvia automaticamente", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new TypeError("network"); });
  const view = await mount(t); await view.click("Importar resultados"); await view.upload(csv); await view.confirm(); await view.click("Confirmar importação");
  assert.equal(calls, 1); assert.equal(view.changed(), 0);
  assert.match(text(view.container), /Confira os veículos antes de reenviar/);
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response(JSON.stringify({ error: { code: "FORBIDDEN", reason: "permission_required" } }), { status: 403, headers: { "content-type": "application/json" } }); });
  await view.confirm(); await view.click("Confirmar importação");
  assert.equal(calls, 2); assert.match(text(view.container), /Acesso não permitido/);
  assert.equal(view.button("Confirmar importação"), undefined);
});

test("T-04B-IMPORT-06: contagem da prévia segue o CSV do servidor, inclusive aspas e linha dentro do campo", () => {
  for (const delimiter of [",", ";"] as const) {
    const content = '\ufefflot_id' + delimiter + 'outcome' + delimiter + 'round_number' + delimiter + 'sold_amount' + delimiter + 'winner_name\r\n' + 'lote' + delimiter + 'SOLD' + delimiter + '1' + delimiter + '120.50' + delimiter + '"Nome com\nlinha e ""aspas"""\r\n\r\n';
    const preview = previewResultFile("arquivo.csv", content);
    const backend = parseCsv(content, delimiter).filter(({ cells, closedQuotes }) => !closedQuotes || cells.length > 1 || cells[0]?.trim());
    assert.equal(preview.lines.length, backend.length - 1);
    assert.deepEqual(preview.lines.map((line) => [line.row, line.outcome, line.round, line.amount, line.issue]), [[2, "SOLD", "1", "120.50", null]]);
  }
  assert.throws(() => previewResultFile("arquivo.csv", "outcome,round_number\n"), /não contém/);
  assert.throws(() => previewResultFile("arquivo.csv", "coluna\nvalor"), /cabeçalho/);
  assert.throws(() => previewResultFile("arquivo.csv", "x".repeat(1_048_577)), /até 1 MB/);
  assert.equal(previewResultFile("arquivo.csv", 'outcome,round_number\nSOLD,"1').lines[0]!.issue, "Campo com aspas não fechadas.");
});

test("T-04B-IMPORT-07: recibo incompleto ou com contagens impossíveis não vira sucesso", () => {
  assert.throws(() => adaptResultImportReceipt({ data: { ...receipt, row_count: 2 } }), /incompleto/);
  assert.throws(() => adaptResultImportReceipt({ data: { ...receipt, rows: [] } }), /incompleto/);
  assert.throws(() => adaptResultImportReceipt({ data: { ...receipt, rows: [{ row: 2, status: "ALIEN" }] } }), /recibo/);
  const reread = adaptResultImportReceipt({ data: { ...receipt, created: false } });
  assert.equal(reread.repeatedFile, true);
});

test("T-04B-HIST-UI-01: o detalhe autorizado oferece a consulta ao histórico persistido", () => {
  assert.match(detail(true), /Histórico de importações/);
  assert.doesNotMatch(detail(false), /Histórico de importações/);
});

test("T-04B-HIST-UI-02: consulta sob demanda usa páginas do servidor e não expõe o arquivo privado", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const path = String(input); paths.push(path);
    return answer({ items: [{ id: "importacao-ficticia", row_count: 3, applied_count: 1, replayed_count: 1, rejected_count: 1, status: "PARTIAL", created_at: "2026-12-20T12:00:00Z", file_name: "private-path.csv" }], has_more: !path.includes("offset=20") }, 200);
  });
  const view = await mount(t);
  assert.equal(paths.length, 0);
  await view.click("Histórico de importações");
  assert.match(paths[0]!, /result-imports\?limit=20&offset=0$/);
  assert.match(text(view.container), /Com linhas recusadas/);
  assert.doesNotMatch(text(view.container), /private-path|PARTIAL/);
  await view.click("Mais antigas");
  assert.match(paths[1]!, /result-imports\?limit=20&offset=20$/);
  assert.equal(propsOf(view.button("Mais antigas")!).disabled, true);
});

test("T-04B-HIST-UI-03: leitura antiga é descartada e 403 do histórico vira acesso não permitido", async (t) => {
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { finish = resolve; }));
  const view = await mount(t); await view.click("Histórico de importações");
  await view.render("outra-org");
  await act(async () => finish(answer({ items: [], has_more: false }, 200)));
  assert.doesNotMatch(text(view.container), /Nenhuma importação/);
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 403, headers: { "content-type": "application/json" } }));
  await view.click("Histórico de importações");
  assert.match(text(view.container), /Acesso não permitido/);
});

test("T-04B-IMPORT-08: leitura atrasada de arquivo não substitui a escolha mais recente", async (t) => {
  const view = await mount(t); await view.click("Importar resultados");
  let finish!: (value: string) => void;
  const pending = new Promise<string>((resolve) => { finish = resolve; });
  await view.upload(csv, pending);
  await view.upload(csv + "outro-lote,SOLD,2,140.00,outra-pessoa,outra-nota\r\n");
  await act(async () => finish(csv));
  assert.match(text(view.container), /Prévia: 2 linha/);
});
