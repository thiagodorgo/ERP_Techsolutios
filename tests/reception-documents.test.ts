import test from "node:test";
import assert from "node:assert/strict";
import { receptionDocuments } from "../src/modules/impound/reception-documents.rules.js";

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
