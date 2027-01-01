import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";
import type { PresentationItem } from "../src/modules/patios/presentations/presentations.types";

const dom = installMiniDom();
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { createRoot } = await import("react-dom/client");
const { PresentationHistory } = await import("../src/modules/patios/presentations/components/PresentationHistory");
const { adaptPresentationHistory, PRESENTATION_HISTORY_FIELDS } = await import("../src/modules/patios/presentations/presentations.adapter");
const { PRESENTATION_SNAPSHOT_FIELDS } = await import("../../src/modules/impound/impound.presentation.types");
const item: PresentationItem = {
  id: "presentation", processId: "process", releaseId: null, version: 1,
  dueAt: "2026-12-10T15:00:00.000Z", presentedAt: null, voidedAt: null, voidReason: null,
  state: "OPEN", overdue: false, vehicle: { plate: "TST1A23", brand: null, model: null, color: null }, notification: null,
};
const printButtons = (container: Parameters<typeof elements>[0]) => elements(container, el => el.localName === "button" && text(el).trim() === "Imprimir histórico");

test("C01 M05-08 CA-06: projeção visual acompanha integralmente o contrato de snapshot do servidor", () => {
  assert.deepEqual(Object.keys(PRESENTATION_HISTORY_FIELDS), [...PRESENTATION_SNAPSHOT_FIELDS]);
  const snapshot = Object.fromEntries(PRESENTATION_SNAPSHOT_FIELDS.map(field => [field, null]));
  const events = adaptPresentationHistory({ data: { versions: [{ kind: "ORIGINAL", version: 1, snapshot: { ...snapshot, technicalReference: "internal-reference" } }], acts: [] } });
  assert.ok(events);
  assert.deepEqual(events[0]?.snapshot, snapshot);
});

test("C01 M05-08 CA-06: botão de impressão some sem leitura e reaparece ao receber a permissão", async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { versions: [], acts: [] } }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    for (const permissions of [undefined, [], ["impound:read"], ["presentation:read"], []]) {
      await React.act(async () => root.render(<PresentationHistory item={item} context={{ token: "test-session", permissions }} onRefused={() => undefined} />));
      assert.equal(printButtons(container).length, permissions?.includes("presentation:read") ? 1 : 0);
    }
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = savedFetch;
  }
});

test("C01 M05-08 CA-06: falha da impressão informa erro e permite nova tentativa com a mesma leitura", async () => {
  const savedFetch = globalThis.fetch;
  const savedPrint = Object.getOwnPropertyDescriptor(dom.win, "print");
  let attempts = 0;
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    return new Response(JSON.stringify({ data: { versions: [], acts: [] } }));
  };
  Object.defineProperty(dom.win, "print", { configurable: true, value: () => { if (++attempts === 1) throw new Error("printer unavailable"); } });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(<PresentationHistory item={item} context={{ token: "test-session", permissions: ["presentation:read"] }} onRefused={() => undefined} />));
    await React.act(async () => (propsOf(printButtons(container)[0]!).onClick as () => void)());
    assert.match(text(container), /Não foi possível abrir a impressão/);
    assert.equal(elements(container, el => el.hasAttribute("data-presentation-history-print")).length, 0);
    await React.act(async () => (propsOf(printButtons(container)[0]!).onClick as () => void)());
    assert.equal(attempts, 2);
    assert.equal(reads, 1);
    assert.doesNotMatch(text(container), /Não foi possível abrir a impressão/);
    assert.equal(elements(container, el => el.hasAttribute("data-presentation-history-print")).length, 0);
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = savedFetch;
    if (savedPrint) Object.defineProperty(dom.win, "print", savedPrint);
    else Reflect.deleteProperty(dom.win, "print");
  }
});
