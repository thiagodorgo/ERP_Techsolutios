import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// cltelafiscal — notas na lista de processos (M07-02c / M07-05 05c), origem e exportação das retiradas (M06-06 06c) e
// histórico de termos (M02-12 12d). Rede dublada no contrato que o servidor já tem.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { adaptManualNotes, adaptNfseSummary, adaptProcessNfse, nfseCellText } = await import("../src/modules/patios/processes/nfse-list");
const { focusFromCardKey } = await import("../src/modules/patios/processes/processes.url");
const { buildQuery } = await import("../src/modules/patios/processes/processes.service");
const { adaptAuctionPickupPage, buildPickupSearch, readPickupQuery, writePickupQuery } = await import("../src/modules/patios/auction/auction-pickups.adapter");
const { adaptTermHistory } = await import("../src/modules/patios/processes/exit-documents.adapter");
const { NfseSummaryCards, ManualNotesDetail } = await import("../src/modules/patios/processes/components/NfseListPanel");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const summary = (processes: number) => ({ data: { kpis: {
  toIssue: { processes, notes: processes }, processing: { processes: 0, notes: 0 }, stuck: { processes: 1, notes: 2 },
  rejected: { processes: 0, notes: 0 }, unknown: { processes: 0, notes: 0 }, confirmedThisMonth: { processes: 3, notes: 4, amount: "1.00" }, lockedYards: 1,
} } });

test("célula da nota: pior estado, pendência com dias, contagem emitidas/com nota e linha sem nota", () => {
  const stuck = adaptProcessNfse({ worst: "stuck", withNote: 2, confirmed: 1, stuckDays: 3, noNoteReason: null })!;
  assert.deepEqual([nfseCellText(stuck).label, nfseCellText(stuck).count], ["Parada há 3 dias", "1/2"]);
  const none = adaptProcessNfse({ worst: null, withNote: 0, confirmed: 0, noNoteReason: "no_settled_charges" })!;
  assert.equal(nfseCellText(none).label, "Sem cobrança quitada");
  assert.equal(adaptProcessNfse(null), null);
});

test("filtro da nota vai ao servidor como nfse_situation e volta do endereço", () => {
  const focus = focusFromCardKey("nfse:stuck", new Date(), "A")!;
  assert.equal(focus.label, "Nota parada");
  assert.match(buildQuery(focus.filters), /(^|[?&])nfse_situation=stuck(&|$)/);
  assert.equal(focusFromCardKey("nfse:inventada", new Date(), "A"), null);
});

test("resumo incompleto é erro, nunca zero; anulada continua marcada no detalhe", () => {
  assert.equal(adaptNfseSummary(summary(5)).counts.to_issue, 5);
  assert.throws(() => adaptNfseSummary({ data: { kpis: {} } }));
  const notes = adaptManualNotes({ data: [{ id: "a", documentNumber: "1", status: "REGISTERED" }, { id: "b", documentNumber: "2", status: "VOIDED" }] });
  assert.deepEqual(notes.map((note) => note.voided), [false, true]);
});

test("retiradas do sistema antigo: origem no endereço e no pedido; linha sem processo fica, sem dossiê", () => {
  const query = readPickupQuery(new URLSearchParams("ret_origem=antigo"));
  assert.equal(query.source, "legacy");
  assert.match(buildPickupSearch(query, 20), /(^|&)source=legacy(&|$)/);
  const params = new URLSearchParams();
  writePickupQuery(params, query);
  assert.equal(params.get("ret_origem"), "antigo");
  assert.doesNotMatch(buildPickupSearch(readPickupQuery(new URLSearchParams()), 20), /source=/);
  const page = adaptAuctionPickupPage({ data: { total: 1, items: [{ id: "x", source: "legacy", process_id: null, collector_name: "M*** S***" }] } });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0]!.processId, null);
  assert.equal(page.items[0]!.collectorName, "M*** S***");
});

test("histórico de termos: só os de saída, um por documento na última versão", () => {
  const row = (documentId: string, version: number, documentType = "DRIVER_TERM") => ({ documentId, version, documentType, issuedAt: "2026-12-0" + version + "T12:00:00Z" });
  const history = adaptTermHistory({ items: [row("d1", 1), row("d1", 2), row("d2", 1, "RELEASE_RECEIPT")] })!;
  assert.deepEqual(history.map((item) => [item.documentId, item.version]), [["d1", 2]]);
});

test("indicadores de nota: filtram, recusa aparece como acesso negado e resposta atrasada de outra organização não vence", async () => {
  const pending: { url: string; reply: (status: number, body: unknown) => void }[] = [];
  globalThis.fetch = ((input: unknown) => new Promise((resolve) => {
    pending.push({ url: String(input), reply: (status, body) => resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) });
  })) as typeof fetch;
  const container = dom.doc.createElement("div") as unknown as MiniDomElement;
  dom.doc.body.appendChild(container as never);
  const root = createRoot(container as unknown as Element);
  const toggled: string[] = [];
  const view = (tenantId: string) => h(NfseSummaryCards, { context: { tenantId, token: "t" }, yardId: "", revision: 0, active: null, onToggle: (filter: string) => toggled.push(filter) });

  await act(async () => root.render(view("org-a")));
  await settle();
  await act(async () => root.render(view("org-b")));
  await settle();
  pending[1]!.reply(200, summary(7));
  pending[0]!.reply(200, summary(99));
  await settle();
  assert.match(text(container), /7/);
  assert.doesNotMatch(text(container), /99/);
  const buttons = elements(container, (el) => el.localName === "button" && /Nota parada/.test(text(el)));
  assert.equal(buttons.length, 1);
  await act(async () => { (propsOf(buttons[0]!).onClick as () => void)(); });
  assert.deepEqual(toggled, ["stuck"]);

  await act(async () => root.render(view("org-c")));
  await settle();
  assert.doesNotMatch(text(container), /7/);
  pending[2]!.reply(403, { error: { message: "no" } });
  await settle();
  assert.match(text(container), /Acesso não permitido/);
  await act(async () => root.unmount());

  const second = createRoot(container as unknown as Element);
  await act(async () => second.render(h(ManualNotesDetail, { context: { tenantId: "org-a", token: "t" }, processId: "p1" })));
  await settle();
  assert.match(pending[3]!.url, /\/impound-processes\/p1\/manual-fiscal-documents$/);
  pending[3]!.reply(200, { data: [{ id: "b", documentType: "NFSE", documentNumber: "55", issueDate: "2026-12-10", status: "VOIDED" }] });
  await settle();
  assert.match(text(container), /nº 55 · 10\/12\/2026 · Anulada · lançada à mão/);
  await act(async () => second.unmount());
});
