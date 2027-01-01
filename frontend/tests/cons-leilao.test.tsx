import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { LeilaoCadastroModal } = await import("../src/modules/patios/auction/pages/LeilaoModais");
const { auctionReasonLabel, auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");
const { missingAuctionTermMessage } = await import("../src/modules/patios/auction/auction.service");
const { recordAuctionPickup } = await import("../src/modules/patios/auction/auction.service");
const { queueAvailabilityMessage } = await import("../src/modules/patios/notifications/notifications.adapter");
const { EventLotActions } = await import("../src/modules/patios/auction/components/EventLotActions");
const { EnvioAcoes } = await import("../src/modules/patios/auction/pages/views/EnvioLeiloeiro");
const { assignAuctioneer, listAuctioneers, saveAuctioneer, deactivateAuctioneer } = await import("../src/modules/patios/letter-cadastros/auctioneers.service");
const h = React.createElement;
const act = (React as unknown as { act: (callback: () => unknown) => Promise<void> }).act;

test("D1/D2: primeiro leilão mostra Filial; única opção selecionada e edital obrigatório", async (t) => {
  const container = dom.doc.createElement("div"); dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(() => root.unmount()); dom.doc.body.removeChild(container); });
  const sent: unknown[] = [];
  const render = (branches: { id: string; name: string; events: number }[]) => act(() => root.render(h(LeilaoCadastroModal, { key: String(branches.length), open: true, branches, busy: false, error: null, onClose() {}, onSubmit: (input) => sent.push(input) })));
  await render([]);
  assert.match(text(dom.doc.body), /Filial/);
  assert.ok(elements(dom.doc.body, (node) => node.localName === "select" && node.getAttribute("id") === "leilao-filial")[0]);
  await render([{ id: "branch-synthetic", name: "Filial sintética", events: 0 }]);
  const filial = elements(dom.doc.body, (node) => node.localName === "select" && node.getAttribute("id") === "leilao-filial")[0]!;
  assert.equal(propsOf(filial).value, "branch-synthetic");
  assert.equal(propsOf(filial).required, true);
  for (const [id, value] of [["leilao-nome", "Primeiro leilão"], ["leilao-data", "2027-04-15"]]) {
    const input = elements(dom.doc.body, (node) => node.getAttribute("id") === id)[0]!;
    await act(() => (propsOf(input).onChange as (event: unknown) => void)({ target: { value } }));
  }
  const submit = () => elements(dom.doc.body, (node) => node.localName === "button" && text(node) === "Cadastrar leilão")[0]!;
  assert.equal(propsOf(submit()).disabled, true);
  const edital = elements(dom.doc.body, (node) => node.getAttribute("id") === "leilao-edital")[0]!;
  assert.equal(propsOf(edital).required, true);
  await act(() => (propsOf(edital).onChange as (event: unknown) => void)({ target: { value: "2027-03-01" } }));
  assert.equal(propsOf(submit()).disabled, false);
  const form = elements(dom.doc.body, (node) => node.localName === "form")[0]!;
  await act(() => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  assert.equal((sent[0] as { branchId: string }).branchId, "branch-synthetic");
});

test("D4/D9c: recusas dizem o que falta e onde corrigir", () => {
  assert.match(auctionReasonLabel("auction_custody_removal_charge_missing"), /encargo de remoção/);
  const message = missingAuctionTermMessage("Dados ausentes: legalName, matrixDocument, auctioneerName, yard.state.");
  assert.match(message, /razão social em cadastro da organização/);
  assert.match(message, /documento da matriz/);
  assert.match(message, /vinculação ao edital/);
  assert.match(message, /UF.*Pátios/);
  assert.doesNotMatch(message, /legalName|matrixDocument|auctioneerName|yard.state/);
  assert.match(auctionActionErrorMessage("auction_external_sale_disabled", 409), /Retorno do leilão/);
});

test("D2: data do edital é obrigatória no formulário", async (t) => {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(() => root.unmount()); dom.doc.body.removeChild(container); });
  await act(() => root.render(h(LeilaoCadastroModal, { open: true, branches: [{ id: "branch", name: "Filial sintética", events: 0 }], busy: false, error: null, onClose() {}, onSubmit() {} })));
  const edital = elements(dom.doc.body, (node) => node.getAttribute("id") === "leilao-edital")[0]!;
  assert.equal(propsOf(edital).required, true);
  assert.doesNotMatch(text(dom.doc.body), /opcional; informação do rito/);
});

test("D9a: Arrematado só aparece para condução interna confirmada pelo servidor", () => {
  const access = { context: {}, canRecordResult: true, canWithdraw: false, onChanged() {} };
  const render = (conduct: string) => renderToStaticMarkup(h(EventLotActions, { eventId: "event", lot: { id: "lot", conduct } as never, access, onDone() {} }));
  assert.doesNotMatch(render("AUCTIONEER"), /Arrematado/);
  assert.doesNotMatch(render("UNKNOWN"), /Arrematado/);
  assert.match(render("INTERNAL"), /Arrematado/);
});

test("D9c: recusa da retirada informa somente os dados que o servidor apontou", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ error: { reason: "term_snapshot_incomplete", message: "Dados obrigatórios ausentes: matrixDocument." } }), { status: 409, headers: { "content-type": "application/json" } }));
  await assert.rejects(recordAuctionPickup({}, "process-synthetic"), (error: unknown) => {
    assert.match((error as Error).message, /documento da matriz em cadastro da organização/);
    assert.doesNotMatch((error as Error).message, /razão social|UF|nome do leiloeiro/);
    return true;
  });
});

test("D10: envio por fora oferece retorno sem tentativa de envio pelo sistema", () => {
  const model = { envio: { dispatches: [], auctioneers: [] }, portalAccess: undefined } as never;
  const markup = renderToStaticMarkup(h(MemoryRouter, null, h(EnvioAcoes, { model, item: { id: "event", hasSentOutside: true } as never })));
  assert.match(markup, /retorno=event/);
  assert.match(markup, /Retorno do leilão/);
});

test("D3: edital complementar antes do prazo não promete botão de registro", () => {
  assert.doesNotMatch(queueAvailabilityMessage({ kind: "COMPLEMENTARY_EDICT", notificationId: null, overdue: false })!, /registre agora/);
  assert.match(queueAvailabilityMessage({ kind: "OWNER_INITIAL", notificationId: null, overdue: false })!, /registre agora/);
});

test("D6: cadastro usa listar, criar, editar e desativar nas rotas existentes", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, options?: RequestInit) => {
    calls.push(`${options?.method ?? "GET"} ${String(url)}`);
    if (options?.method === "PUT") assert.deepEqual(JSON.parse(String(options.body)), { auction_edict_id: "edict", official_auctioneer_id: "auctioneer" });
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const fields = { name: "Leiloeiro sintético", branch_id: "branch", registration_number: "123", email: "teste@example.invalid" };
  await listAuctioneers({}, new AbortController().signal);
  await saveAuctioneer({}, fields);
  await saveAuctioneer({}, fields, "auctioneer");
  await deactivateAuctioneer({}, "auctioneer");
  await assignAuctioneer({}, "edict", "auctioneer");
  assert.deepEqual(calls.map((call) => call.replace(/^([A-Z]+) .*\/letter-cadastros/, "$1 /letter-cadastros")), ["GET /letter-cadastros/auctioneers", "POST /letter-cadastros/auctioneers", "PATCH /letter-cadastros/auctioneers/auctioneer", "DELETE /letter-cadastros/auctioneers/auctioneer", "PUT /letter-cadastros/auctioneers/assignments/by-edict"]);
});
