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

test("T-04W-4a reimprime a recusa e as duas testemunhas congeladas nos dois formatos", async () => {
  process.env.VITE_USE_MOCKS = "false";
  process.env.VITE_API_BASE_URL = "/api/v1";
  const { elements, installMiniDom, propsOf, text } = await import("./helpers/mini-dom");
  const dom = installMiniDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ExitInspectionTermModal } = await import("../src/modules/patios/processes/components/documents/ExitInspectionTermModal");
  const originalFetch = globalThis.fetch;
  const acknowledgement = { refused: true, refusalReason: "Recusa congelada na emissão", witnesses: ["Primeira testemunha", "Segunda testemunha"] };
  try {
    for (const print of [undefined, { pages: 2, title: "Molde congelado", inspection: { observation: "Observação da ficha" } }]) {
      const requests: string[] = [];
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        requests.push(url);
        assert.match(url, /\/documents\/EXIT_INSPECTION_TERM\/issue-and-print$/);
        assert.deepEqual(JSON.parse(String(init?.body)), { documentId: "term-old", version: 1 });
        return Response.json(documentResponse({ acknowledgement, print }), { status: 201 });
      };
      const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
      const root = createRoot(container as unknown as Element);
      try {
        await React.act(async () => root.render(React.createElement(ExitInspectionTermModal, {
          context: { tenantId: "org-1" }, processId: "proc-1", source: { documentId: "term-old", version: 1 },
          onClose() {}, onIssued() {},
        })));
        const prepare = elements(dom.doc.body, (el) => el.localName === "button" && text(el) === "Preparar reimpressão")[0];
        assert.ok(prepare);
        await React.act(async () => (propsOf(prepare).onClick as () => void)());
        const printed = elements(dom.doc.body, (el) => el.getAttribute("class") === "vistoria-saida-print")[0];
        assert.ok(printed, "o termo histórico ficou pronto para imprimir");
        const output = text(printed);
        assert.match(output, /Recusa congelada na emissão/, print ? "formato posicionado" : "formato histórico");
        assert.ok(output.indexOf("Primeira testemunha") >= 0 && output.indexOf("Primeira testemunha") < output.indexOf("Segunda testemunha"));
        assert.equal(requests.length, 1, "a reimpressão usa o documento versionado");
      } finally {
        await React.act(async () => root.unmount());
        dom.doc.body.removeChild(container);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
