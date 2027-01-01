import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: typeof React }).React = React;

const context = { token: "test-session", tenantId: "test-organization" };
const response = (versions: unknown[], acts: unknown[]) => ({ data: { versions, acts } });

test("M05-08d T-F08 · CA-06: histórico ilegível não vira uma impressão parcial", async (t) => {
  const { adaptPresentationHistory } = await import("../src/modules/patios/presentations/presentations.adapter");
  const original = { kind: "ORIGINAL", version: 1, recordedAt: "2026-12-01T12:00:00.000Z" };
  const presented = { kind: "PRESENTED", occurredAt: "2026-12-02T12:00:00.000Z" };
  for (const [name, value] of [
    ["versão nula", response([original, null], [presented])],
    ["ato nulo", response([original], [presented, null])],
    ["espécie de versão desconhecida", response([original, { kind: "FUTURE_VERSION" }], [presented])],
    ["espécie de ato desconhecida", response([original], [presented, { kind: "FUTURE_ACT" }])],
    ["chave herdada de objeto", response([{ kind: "toString" }], [presented])],
    ["snapshot ilegível", response([{ ...original, snapshot: "incompleto" }], [presented])],
    ["valor de campo ilegível", response([{ ...original, snapshot: { repair: { text: "incompleto" } } }], [presented])],
  ] as const) {
    await t.test(name, () => assert.equal(adaptPresentationHistory(value), null));
  }
  assert.deepEqual(adaptPresentationHistory(response([], [])), []);
});

test("M05-08d T-F08 · CA-06: serviço recusa histórico parcial e conserva erro recuperável", async () => {
  const { fetchPresentationHistory } = await import("../src/modules/patios/presentations/presentations.service");
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify(response([{ kind: "ORIGINAL" }], [null])), {
      headers: { "content-type": "application/json" },
    });
    await assert.rejects(fetchPresentationHistory(context, "process", "presentation"), /presentation_history_contract_invalid/);
  } finally {
    globalThis.fetch = previous;
  }
});

test("M05-08d T-A09/T-F08 · CA-06: histórico imprimível conserva versões, valores e procedência na ordem", async () => {
  const { adaptPresentationHistory } = await import("../src/modules/patios/presentations/presentations.adapter");
  const { PresentationHistorySheet } = await import("../src/modules/patios/presentations/components/PresentationHistory");
  const events = adaptPresentationHistory(response([
    { kind: "CORRECTION", version: 2, recordedAt: "2026-12-03T12:00:00.000Z", authorName: "Operador de teste", reason: "Prazo retificado", snapshot: { vehiclePlate: "TST1A23", dueAt: "2026-12-20T15:00:00.000Z", repair: "Reparo retificado", ownerName: null } },
    { kind: "LEGACY_IMPORT", version: 1, recordedAt: "2026-12-01T12:00:00.000Z", snapshot: { vehiclePlate: "TST1A23", dueAt: "2026-12-10T15:00:00.000Z", repair: "Reparo original", note: "Observação histórica", ownerName: null, storageKey: "never-print-storage", recordedBy: "never-print-user" } },
  ], [
    { kind: "PRESENTED", occurredAt: "2026-12-04T12:00:00.000Z", authorName: "Operador de teste", reason: "Conferido no pátio", proofId: "never-print-proof" },
    { kind: "NOTIFIED", occurredAt: null, originLabel: "importado do sistema antigo" },
  ]));
  assert.ok(events);
  assert.deepEqual(events.map(event => event.kind), ["NOTIFIED", "IMPORTED", "CORRECTED", "PRESENTED"]);
  assert.equal(events[1]?.snapshot?.ownerName, null);
  assert.equal(Object.hasOwn(events[1]?.snapshot ?? {}, "ownerDocument"), false);
  const html = renderToStaticMarkup(<PresentationHistorySheet events={events} />);
  const plain = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  for (const value of ["Histórico de reapresentação", "Versão 1", "Versão 2", "TST1A23", "10/12/2026", "20/12/2026", "Reparo original", "Reparo retificado", "Observação histórica", "Prazo retificado", "Conferido no pátio", "Operador de teste", "importado do sistema antigo", "data não informada", "Com comprovante anexado"]) {
    assert.ok(plain.includes(value), `campo ou rótulo ausente: ${value}`);
  }
  assert.ok(plain.indexOf("Reparo original") < plain.indexOf("Reparo retificado"));
  assert.ok(plain.indexOf("Reparo retificado") < plain.indexOf("Conferido no pátio"));
  assert.doesNotMatch(html, /never-print-|storageKey|recordedBy/);
});

test("M05-08d T-F08 · CA-06: folha do termo preserva campos, títulos e ordem do retrato emitido", async () => {
  const { RepairTermSheet } = await import("../src/modules/patios/presentations/components/RepairTermPrint");
  const item = {
    id: "presentation", processId: "process", releaseId: null, version: 3,
    dueAt: "2026-12-30T15:00:00.000Z", presentedAt: "2026-12-29T15:00:00.000Z",
    voidedAt: null, voidReason: null, state: "PRESENTED" as const, overdue: false, notification: null,
    vehicle: { plate: "NEW1A23", brand: "Marca atual", model: "Modelo atual", color: "Azul" },
  };
  const term = {
    documentId: "document", presentationId: item.id, presentationVersion: 1,
    dueAt: "2026-12-10T15:00:00.000Z", presentedAt: "2026-12-09T15:30:00.000Z", issuedAt: "2026-12-09T16:00:00.000Z",
    printSnapshot: {
      vehicle: { plate: "OLD1A23", brand: "Marca histórica", model: "Modelo histórico", color: "Verde" },
      issuer: { displayName: "Organização da emissão", cnpj: null, phone: null, address: { postalCode: null, street: null, number: null, district: null, city: "Cidade da emissão", state: "SP" } },
      originLabel: "importado do sistema antigo",
    },
  };
  const html = renderToStaticMarkup(<RepairTermSheet item={item} term={term} letterhead={{ status: "unavailable" }} />);
  const plain = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const ordered = ["Organização da emissão", "Termo de reapresentação após reparo", "Placa:", "OLD1A23", "Veículo:", "Marca histórica", "Modelo histórico", "Prazo de apresentação:", "10/12/2026", "Apresentado em:", "09/12/2026", "Termo emitido em:", "Origem do registro:", "importado do sistema antigo", "Responsável pelo veículo"];
  let position = 0;
  for (const value of ordered) {
    const next = plain.indexOf(value, position);
    assert.ok(next >= position, `campo, título ou ordem divergente: ${value}`);
    position = next + value.length;
  }
  assert.doesNotMatch(plain, /NEW1A23|Marca atual|30\/12\/2026|29\/12\/2026/);
});
