import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

(globalThis as { React?: typeof React }).React = React;

const ITEM = {
  id: "11111111-1111-4111-8111-111111111111",
  processId: "22222222-2222-4222-8222-222222222222",
  releaseId: null,
  dueAt: "2026-12-20T15:00:00.000Z",
  presentedAt: null,
  voidedAt: null,
  voidReason: null,
  state: "OVERDUE",
  vehicle: { plate: "TST1A23", brand: "Marca", model: "Modelo", color: "Cinza" },
  notification: null,
} as const;

test("adapter: lê items e total da raiz, descarta linha inválida e nunca inventa número", async () => {
  const { adaptPresentationsResponse } = await import("../src/modules/patios/presentations/presentations.adapter");
  const direct = adaptPresentationsResponse({
    items: [
      ITEM,
      { ...ITEM, id: "" },
      { ...ITEM, processId: "" },
      { ...ITEM, dueAt: "" },
      { ...ITEM, state: "" },
    ],
    total: 9,
  });
  assert.equal(direct.items.length, 1);
  assert.equal(direct.total, 9);
  assert.deepEqual(direct.items[0]?.vehicle, ITEM.vehicle);
  assert.equal(direct.items[0]?.notification, null);
  assert.equal(adaptPresentationsResponse({ data: { items: [ITEM], total: 4 } }).total, 4);
  for (const invalid of [
    { items: [ITEM] },
    { items: [ITEM], total: -1 },
    { items: [ITEM], total: 1.5 },
    { items: [ITEM], total: "9" },
  ]) assert.deepEqual(adaptPresentationsResponse(invalid), { items: [], total: 0 });
});

test("query: state, notified, page e page_size certos; nada de placa, período ou tenant", async () => {
  const { presentationCountQuery, presentationsQuery } = await import("../src/modules/patios/presentations/presentations.adapter");
  const query = new URLSearchParams(presentationsQuery("sem-notificacao", 2, 50));
  assert.equal(query.get("state"), "OVERDUE");
  assert.equal(query.get("notified"), "false");
  assert.equal(query.get("page"), "2");
  assert.equal(query.get("page_size"), "50");
  assert.equal(query.has("tenant_id"), false);
  assert.equal(query.has("plate"), false);
  for (const target of ["vencidas", "no-prazo", "sem-notificacao", "apresentados", "anuladas"] as const) {
    const count = new URLSearchParams(presentationCountQuery(target));
    assert.equal(count.get("page"), "1");
    assert.equal(count.get("page_size"), "1");
  }
});

test("query vencidas envia somente OVERDUE e paginação", async () => {
  const { presentationsQuery } = await import("../src/modules/patios/presentations/presentations.adapter");
  const query = new URLSearchParams(presentationsQuery("vencidas", 3, 25));
  assert.deepEqual([...query.entries()], [
    ["page", "3"],
    ["page_size", "25"],
    ["state", "OVERDUE"],
  ]);
  assert.equal(query.has("notified"), false);
  assert.equal(query.has("tenant_id"), false);
  assert.equal(query.has("yard_id"), false);
});

test("rótulos: situação, prazo e notificação em português de negócio, com now fixo", async () => {
  const adapter = await import("../src/modules/patios/presentations/presentations.adapter");
  const now = new Date("2026-12-20T12:00:00.000Z");
  assert.equal(adapter.STATE_LABELS.OVERDUE, "Vencida");
  assert.match(adapter.presentationDueLabel({ ...ITEM, dueAt: "2026-12-18T12:00:00.000Z" }, now), /vencida há 2 dias/);
  assert.equal(adapter.presentationDueLabel({ ...ITEM, dueAt: "2026-12-20T22:00:00.000Z" }, now), "vence hoje");
  assert.match(adapter.presentationDueLabel({ ...ITEM, dueAt: "2026-12-21T22:00:00.000Z" }, now), /vence em 1 dia/);
  assert.equal(adapter.presentationNotificationLabel(null), "—");
  assert.equal(adapter.presentationNotificationLabel({ id: "n", status: "DUE", issuedAt: null, channel: null, note: null }), "Devida");
});

test("alvos: readTarget saneia valor estranho e targetFilter mapeia os cinco blocos", async () => {
  const { readTarget, targetFilter } = await import("../src/modules/patios/presentations/presentations.adapter");
  assert.equal(readTarget(null), null);
  assert.equal(readTarget("x"), null);
  assert.deepEqual(targetFilter("vencidas"), { state: "OVERDUE" });
  assert.deepEqual(targetFilter("no-prazo"), { state: "OPEN" });
  assert.deepEqual(targetFilter("sem-notificacao"), { state: "OVERDUE", notified: false });
  assert.deepEqual(targetFilter("apresentados"), { state: "PRESENTED" });
  assert.deepEqual(targetFilter("anuladas"), { state: "VOIDED" });
});

// A anulação também escreve, só pelo service.
const VOID_PRESENTATION_POST = /apiRequest<unknown>\(`\$\{presentationPath\(processId, presentationId\)\}\/void`, \{\s*\.\.\.context, method: "POST", body: \{ \.\.\.fields, expected_version: expectedVersion \},\s*\}\)/;
const TERM_POST = /\{ \.\.\.context, method: "POST", body: \{ presentation_id: presentationId, \.\.\.\(documentId \? \{ documentId \} : \{\}\) \} \}/;
const COMPLETE_PRESENTATION_POST = /apiRequest<unknown>\(`\$\{presentationPath\(processId, presentationId\)\}\/complete`, \{\s*\.\.\.context, method: "POST", body: \{ \.\.\.fields, expected_version: expectedVersion \},\s*\}\)/;
test("guardas: rota sob presentation:read, sem cor literal, sem andaime de dev e sem escrita", () => {
  const root = new URL("../src/modules/patios/presentations/", import.meta.url);
  const app = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/patios\/apresentacoes"[\s\S]{0,220}presentation:read/);
  for (const file of ["presentations.types.ts", "presentations.adapter.ts", "presentations.service.ts", "usePresentations.ts", "pages/ApresentacoesPage.tsx", "components/ApresentacoesView.tsx"]) {
    const source = fs.readFileSync(new URL(file, root), "utf8");
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    // B-RAP-REPARO-REAPRESENTACAO (F2): a única escrita POST permitida é o completePresentation do service; qualquer
    // outro POST, neste ou nos demais arquivos, continua vermelho.
    const checked = file === "presentations.service.ts" ? source.replace(COMPLETE_PRESENTATION_POST, "").replace(VOID_PRESENTATION_POST, "").replace(TERM_POST, "") : source;
    if (file === "presentations.service.ts") assert.match(source, COMPLETE_PRESENTATION_POST);
    assert.doesNotMatch(checked, /\b(?:TODO|PLANNED|WIP)\b|method:\s*["']POST["']/);
  }
});

test("tela: monta em carregamento com cabeçalho e cinco blocos, sem dado fabricado", async () => {
  const { ApresentacoesView } = await import("../src/modules/patios/presentations/components/ApresentacoesView");
  const html = renderToString(<MemoryRouter><ApresentacoesView model={{
    list: { items: [], total: 0 }, counts: { vencidas: 0, "no-prazo": 0, "sem-notificacao": 0, apresentados: 0, anuladas: 0 },
    status: "loading", stale: false, lastUpdatedAt: null, target: null, page: 1, pageSize: 25,
    openKey: null, onTarget() {}, onPage() {}, onPageSize() {}, onToggle() {}, onRetry() {}, renderDetail: () => null,
  }} /></MemoryRouter>);
  assert.match(html, /Veículos a apresentar/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Lista/);
  assert.match(html, /Ordenada pelo prazo/);
  assert.doesNotMatch(html, /Listaordenada pelo prazo/);
  assert.doesNotMatch(html, /TST1A23/);
  for (const label of ["Apresentação vencida", "No prazo", "Vencidas sem notificação emitida", "Apresentados", "Anuladas"]) assert.ok(html.includes(label), label);
});
