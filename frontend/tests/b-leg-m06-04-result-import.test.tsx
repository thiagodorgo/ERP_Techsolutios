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
const { EventResultBatch } = await import("../src/modules/patios/auction/components/EventResultBatch");
const { previewResultFile, adaptResultImportReceipt } = await import("../src/modules/patios/auction/auction-result-import");
const { parseCsv } = await import("../../src/infra/csv");
const { createElement } = React;
const act = (React as unknown as { act(callback: () => unknown): Promise<void> }).act;
const permissions = ["screen:patios.auctions", "auction:record_result", "impound:transition"];

const item = adaptAuctionEventList({ items: AUCTION_EVENTS, total: 3 }).items[0]!;
const noop = () => {};
function detail(allowed: boolean, cancelled = false) {
  const model = {
    today: "2026-12-30", detail: { eventId: item.id, loading: false, changes: [], lots: [], lotsTotal: 0, historyFailed: false, lotsError: null }, openId: item.id,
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

test("T-04B-IMPORT-03: volta ao pátio por arquivo exige conferência antes de enviar", async (t) => {
  const calls: unknown[] = []; t.mock.method(globalThis, "fetch", async (...args: unknown[]) => { calls.push(args); return answer(receipt); });
  const view = await mount(t); await view.click("Importar resultados");
  await view.upload(csv.replace("SOLD", "NO_PAYMENT"));
  assert.match(text(view.container), /volta.*custódia.*diárias voltam a contar/i);
  assert.ok(view.button("Confirmar importação"));
  assert.equal(calls.length, 0);
  await view.confirm(); await view.click("Confirmar importação");
  assert.equal(calls.length, 1);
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

test("T-04B-INTERRUPTED: HTTP 500 com recibo interrompido preserva linhas confirmadas e pendentes", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return answer({ ...receipt, status: "INTERRUPTED", applied_count: 1, replayed_count: 0, rejected_count: 0,
      rows: [{ row: 2, status: "APPLIED" }, { row: 3, status: "INTERRUPTED" }, { row: 4, status: "PENDING" }] }, 500);
  });
  const view = await mount(t); await view.click("Importar resultados"); await view.upload(csv); await view.confirm(); await view.click("Confirmar importação");
  assert.match(text(view.container), /Recibo da importação: 3 linha.*1 registrada.*2 a conferir/);
  assert.match(text(view.container), /A conferir/);
  assert.equal(calls, 1);
  assert.equal(view.changed(), 1);
  assert.equal(view.button("Confirmar importação"), undefined);
});

test("T-04B-INTERRUPTED-RECUSA: erro de acesso ou recibo incompleto nunca é recuperado como resultado", async (t) => {
  for (const [status, data] of [[403, { ...receipt, status: "INTERRUPTED" }], [500, { ...receipt, status: "INTERRUPTED", rows: [] }], [500, { ...receipt, status: "COMPLETE" }]] as const) {
    await t.test(`${status} ${data.status} ${data.rows.length} recibos`, async (child) => {
      child.mock.method(globalThis, "fetch", async () => answer(data, status));
      const view = await mount(child); await view.click("Importar resultados"); await view.upload(csv); await view.confirm(); await view.click("Confirmar importação");
      assert.doesNotMatch(text(view.container), /Recibo da importação/);
      assert.equal(view.changed(), 0);
      assert.match(text(view.container), status === 403 ? /Acesso não permitido/ : /Importação não concluída/);
    });
  }
});

test("T-04B-HIST-UI-01: o detalhe autorizado oferece a consulta ao histórico persistido", () => {
  assert.match(detail(true), /Histórico de importações/);
  assert.doesNotMatch(detail(false), /Histórico de importações/);
});

test("T-04B-BATCH-01: o detalhe oferece resultado manual em lote só a quem pode registrá-lo", () => {
  assert.match(detail(true), /Registrar resultados em lote/);
  assert.doesNotMatch(detail(false), /Registrar resultados em lote/);
  assert.doesNotMatch(detail(true, true), /Registrar resultados em lote/);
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

async function mountBatch(t: TestContext) {
  const container = dom.doc.createElement("div"); dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); });
  let changed = 0;
  const lots = [{ id: "lot-a", plate: "SYN1A11", status: "PLANNED" }, { id: "lot-b", plate: "SYN2A22", status: "PLANNED" }, { id: "lot-restrito", plate: "RESTRITO", status: "PLANNED", processRestricted: true }];
  const render = (tenantId = "org-ficticia", keys = permissions) => act(async () => root.render(createElement(EventResultBatch, {
    eventId: "evento-ficticio", lots: lots.map((lot) => ({ ...lot, conduct: "INTERNAL" })) as never, access: { context: { tenantId, permissions: keys }, canRecordResult: true, canWithdraw: false, onChanged: () => { changed++; } },
  })));
  await render();
  const button = (label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => { const el = button(label); assert.ok(el, label); await act(async () => el.click()); };
  const stage = async (amount: string) => {
    for (const [label, value] of [["Arrematante *", "Arrematante fictício"], ["Valor arrematado", amount], ["Nota do leilão", "Nota fictícia"]]) {
      const field = elements(container, (el) => el.localName === "label" && text(el).includes(label!))[0]; assert.ok(field, label);
      const input = elements(field, (el) => el.localName === "input")[0] ?? elements(container, (el) => el.localName === "input" && el.getAttribute("id") === field.getAttribute("for"))[0]; assert.ok(input);
      await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    }
    const form = elements(container, (el) => el.localName === "form")[0]; assert.ok(form);
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  };
  const confirm = async () => {
    const input = elements(container, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0]; assert.ok(input);
    await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ currentTarget: { checked: true } }));
  };
  return { container, button, click, stage, confirm, render, changed: () => changed };
}

test("T-04B-BATCH-02: prepara dois resultados sem gravar e só envia uma vez após conferir a seleção", async (t) => {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", (path: RequestInfo | URL, init?: RequestInit) => {
    writes.push({ path: String(path), body: JSON.parse(String(init?.body)) });
    return new Promise<Response>((resolve) => { finish = resolve; });
  });
  const view = await mountBatch(t); await view.click("Registrar resultados em lote");
  assert.doesNotMatch(text(view.container), /RESTRITO/);
  await view.stage("120,50"); await view.stage("250,00");
  assert.equal(writes.length, 0);
  assert.equal(propsOf(view.button("Confirmar resultados da seleção")!).disabled, true);
  await view.confirm();
  const send = propsOf(view.button("Confirmar resultados da seleção")!).onClick as () => void;
  await act(async () => { send(); send(); });
  assert.equal(writes.length, 1);
  assert.ok(writes[0]!.path.endsWith("/auction-events/evento-ficticio/results"));
  assert.deepEqual(writes[0]!.body.results, [
    { lot_id: "lot-a", outcome: "SOLD", winner_ref: "Arrematante fictício", sold_amount: "120.50", sale_note_reference: "Nota fictícia" },
    { lot_id: "lot-b", outcome: "SOLD", winner_ref: "Arrematante fictício", sold_amount: "250.00", sale_note_reference: "Nota fictícia" },
  ]);
  await act(async () => finish(answer({ applied_count: 1, failed_count: 1, rows: [{ row: 1, created: true }, { row: 2, code: "LOT_NOT_IN_EVENT", reason: "private server detail" }] }, 207)));
  assert.match(text(view.container), /1 confirmado.*1 recusado/);
  assert.match(text(view.container), /O veículo não está no lote ativo/);
  assert.doesNotMatch(text(view.container), /private server detail/);
  assert.equal(view.changed(), 1);
  await view.click("Corrigir 1 resultado(s) recusado(s)");
  const selections = elements(view.container, (element) => element.localName === "tbody").map((element) => text(element));
  assert.ok(selections.some((selection) => selection.includes("SYN2A22")));
  assert.ok(selections.every((selection) => !selection.includes("SYN1A11")));
});

test("T-04B-BATCH-03: falha mantém a seleção sem reenvio automático e conserva a chave da mesma tentativa", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_path: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (bodies.length === 1) throw new TypeError("network");
    return answer({ applied_count: 1, failed_count: 0, rows: [{ row: 1, created: false }] }, 207);
  });
  const view = await mountBatch(t); await view.click("Registrar resultados em lote"); await view.stage("120,50"); await view.confirm(); await view.click("Confirmar resultados da seleção");
  assert.equal(bodies.length, 1); assert.match(text(view.container), /Confira os resultados antes de reenviar/);
  await view.confirm(); await view.click("Confirmar resultados da seleção");
  assert.equal(bodies.length, 2); assert.equal(bodies[1]!.client_action_id, bodies[0]!.client_action_id);
  assert.match(text(view.container), /Já registrado/);
});

test("T-04B-BATCH-04: mudança de organização descarta resposta; cada permissão retirada oculta o gesto", async (t) => {
  let finish!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { finish = resolve; }));
  const view = await mountBatch(t); await view.click("Registrar resultados em lote"); await view.stage("120,50"); await view.confirm(); await view.click("Confirmar resultados da seleção");
  await view.render("outra-org");
  await act(async () => finish(answer({ applied_count: 1, failed_count: 0, rows: [{ row: 1, created: true }] }, 207)));
  assert.equal(view.changed(), 0); assert.doesNotMatch(text(view.container), /Recibo dos resultados/);
  for (const missing of permissions) {
    await view.render("outra-org", permissions.filter((key) => key !== missing));
    assert.equal(view.button("Registrar resultados em lote"), undefined);
  }
});

test("T-04B-TIMEOUT-01: limite do pedido libera a tela e preserva a seleção sem repetir a gravação", async (t) => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  let calls = 0;
  t.mock.method(globalThis, "fetch", (_path: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    return new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }); });
  });
  const view = await mountBatch(t); await view.click("Registrar resultados em lote"); await view.stage("120,50"); await view.confirm(); await view.click("Confirmar resultados da seleção");
  await act(async () => deadline.abort());
  assert.equal(calls, 1); assert.equal(view.changed(), 0);
  assert.match(text(view.container), /Confira os resultados antes de reenviar/);
  assert.ok(view.button("Confirmar resultados da seleção"));
});

test("C3-UI-ARQUIVO · recibo explica em português que o veículo já voltou", () => {
  const result = adaptResultImportReceipt({ data: { row_count: 1, applied_count: 0, replayed_count: 0, rejected_count: 1,
    rows: [{ row: 2, status: "REJECTED", code: "auction_already_returned", reason: "technical internal message" }] } });
  assert.match(result.rows[0].message ?? "", /veículo já voltou ao pátio/i);
  assert.doesNotMatch(result.rows[0].message ?? "", /technical|internal/);
});

test("N1 · conferência de resultado superado usa o texto do servidor sobre resultado mais novo", () => {
  const reason = "O resultado enviado é diferente do que já está gravado. Há resultado mais novo para este veículo. Nada foi alterado.";
  const result = adaptResultImportReceipt({ data: { row_count: 1, applied_count: 0, replayed_count: 0, rejected_count: 1,
    rows: [{ row: 2, status: "REJECTED", code: "RESULT_DIFFERS", reason }] } });
  assert.equal(result.rows[0]!.message, reason);
});
