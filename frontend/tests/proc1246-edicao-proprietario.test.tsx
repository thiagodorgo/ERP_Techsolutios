import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditarProcessoModal } = await import("../src/modules/patios/processes/components/EditarProcessoModal");
const h = React.createElement;
const act = React.act;

test("correção do processo: a recusa do nome do proprietário marca o campo", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method && init.method !== "GET"
      ? new Response(JSON.stringify({ error: { code: "IMPOUND_INVALID", reason: "creation_requirement_missing", field: "owner_name", message: "x" } }), { status: 422, headers: { "content-type": "application/json" } })
      : Response.json({ data: { items: [] } })) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const process = { id: "p1", status: "IN_YARD", ownerName: "Nome antigo" };
  try {
    await act(async () => root.render(h(EditarProcessoModal, { context: { tenantId: "org-1", permissions: [] }, process: process as never, onClose: () => {}, onSaved: () => assert.fail("não salvou") })));
    const form = elements(container, (el) => el.localName === "form")[0]!;
    await act(async () => void (await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} })));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const marked = elements(container, (el) => el.localName === "input" && el.getAttribute("aria-invalid") === "true");
    assert.equal(marked.length, 1);
    assert.ok(text(container).includes("Informe o nome do proprietário."), text(container));
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = previous;
  }
});
