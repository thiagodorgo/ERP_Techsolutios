import test from "node:test";
import assert from "node:assert/strict";
import { receptionDocuments } from "../src/modules/impound/reception-documents.rules.js";

test("guia em papel basta para registrar a conferência com CRLV faltante", () => {
  assert.deepEqual(receptionDocuments(["guia_recolhimento"], []), {
    items: [
      { type: "crlv", present: false },
      { type: "guia_recolhimento", present: true },
    ],
    missing: ["crlv"],
    missingCount: 1,
  });
});

test("anexo vivo conta uma vez e outros documentos não substituem a guia", () => {
  const result = receptionDocuments([], ["crlv", "crlv", "oficio"]);
  assert.deepEqual(result.missing, ["guia_recolhimento"]);
  assert.equal(result.missingCount, 1);
  assert.equal(result.items[0].present, true);
});

test("nenhum documento e ambos são situações válidas", () => {
  assert.equal(receptionDocuments([], []).missingCount, 2);
  assert.equal(receptionDocuments(["guia_recolhimento"], ["crlv"]).missingCount, 0);
});
