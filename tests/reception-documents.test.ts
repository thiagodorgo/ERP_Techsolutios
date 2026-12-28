import test from "node:test";
import assert from "node:assert/strict";
import { receptionDocuments, receptionDocumentsView } from "../src/modules/impound/reception-documents.rules.js";

test("a conferência distingue papel de anexo em todas as combinações", () => {
  const confirmation = { version: 1, paper: [] as ("crlv" | "trv")[], present: [], checkedById: "user", checkedAt: new Date("2026-12-20T00:00:00Z") };
  for (const [paper, attachments, expected] of [
    [[], ["crlv"], []],
    [["crlv"], [], ["crlv"]],
    [["crlv"], ["crlv"], ["crlv"]],
  ] as const) {
    const view = receptionDocumentsView({ ...confirmation, paper }, attachments);
    assert.deepEqual(view.paper, expected);
    assert.equal(view.items[0].present, true);
  }
  assert.deepEqual(receptionDocumentsView(undefined, ["crlv"]).paper, []);
});

test("guia em papel basta para registrar a conferência com CRLV faltante", () => {
  assert.deepEqual(receptionDocuments(["trv"], []), {
    items: [
      { type: "crlv", present: false },
      { type: "trv", present: true },
    ],
    missing: ["crlv"],
    missingCount: 1,
  });
});

test("anexo vivo conta uma vez e outros documentos não substituem a guia", () => {
  const result = receptionDocuments([], ["crlv", "crlv", "oficio"]);
  assert.deepEqual(result.missing, ["trv"]);
  assert.equal(result.missingCount, 1);
  assert.equal(result.items[0].present, true);
});

test("nenhum documento e ambos são situações válidas", () => {
  assert.equal(receptionDocuments([], []).missingCount, 2);
  assert.equal(receptionDocuments(["trv"], ["crlv"]).missingCount, 0);
});

test("guia anexada é o documento de recolhimento do cadastro", () => {
  assert.deepEqual(receptionDocuments([], ["trv"]).missing, ["crlv"]);
});
