import assert from "node:assert/strict";
import test from "node:test";

import { adaptExitInspectionTerm } from "../src/modules/patios/processes/exit-inspection-term";

function documentResponse(documentFields: unknown) {
  return { data: { document: {
    documentId: "term-old",
    documentType: "EXIT_INSPECTION_TERM",
    payload: { sourceAct: { kind: "EXIT_CHECKLIST_RUN", id: "run-old" }, documentFields },
  } } };
}

test("T-04W-4 exibe as respostas, ciência e fotos do termo anterior sem reler a vistoria", () => {
  const photos = Array.from({ length: 12 }, (_, index) => ({ attachmentId: `old-photo-${index + 1}` }));
  const term = adaptExitInspectionTerm(documentResponse({
    items: [{ value: true }, { value: ["S", "A"] }, { value: 0 }],
    acknowledgement: { observation: "Risco conferido pelo retirante." },
    photos,
  }));
  assert.ok(term);
  assert.equal(term.legacyLayout, false);
  assert.deepEqual(term.inspection.map(({ value }) => value), ["Sim", "S, A", 0]);
  assert.equal(term.observation, "Risco conferido pelo retirante.");
  assert.deepEqual(term.photos.map(({ attachmentId }) => attachmentId), photos.map(({ attachmentId }) => attachmentId));
});

test("T-04W-4 lê os rótulos e a ciência diretamente do molde congelado", () => {
  const term = adaptExitInspectionTerm(documentResponse({
    acknowledgement: { observation: "Outra observação." },
    print: { pages: 2, title: "Cabeçalho da versão emitida", inspection: {
      observation: "Observação impressa.",
      fields: [{ label: "Legenda da versão emitida", value: "A", x: 30, y: 260, valueX: 110 }],
    } },
  }));
  assert.ok(term);
  assert.equal(term.title, "Cabeçalho da versão emitida");
  assert.equal(term.observation, "Observação impressa.");
  assert.deepEqual(term.inspection, [{ label: "Legenda da versão emitida", value: "A", x: 30, y: 260, valueX: 110 }]);
});
