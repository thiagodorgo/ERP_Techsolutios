import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { PartyFormModal } = await import("../src/modules/registry/parties/components/PartyFormModal");

test("T-FPARTESB-CHAVE-TELA: perde a resposta, repete a chave e gera outra na nova janela", async (t) => {
  const sent: Array<{ client_action_id: string; display_name: string }> = [];
  const keepFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith("/parties") || init?.method !== "POST") {
      return Response.json({ data: [] });
    }
    sent.push(JSON.parse(String(init.body)));
    if (sent.length === 1) throw new TypeError("Resposta de teste perdida");
    return Response.json({ data: { id: "pessoa-exemplo", displayName: sent.at(-1)!.display_name } }, { status: 201 });
  }) as typeof fetch;
  let saved = 0;
  const root = createRoot(dom.doc.body.appendChild(dom.doc.createElement("div")) as unknown as Element);
  t.after(async () => {
    try { await act(async () => root.unmount()); } finally { globalThis.fetch = keepFetch; }
  });
  const find = (match: (el: MiniDomElement) => boolean) => {
    const element = elements(dom.doc.body, match)[0];
    assert.ok(element);
    return element;
  };
  async function open(key: string) {
    await act(async () => {
      root.render(React.createElement(PartyFormModal, {
        key,
        context: { tenantId: "org-exemplo" },
        onClose: () => {},
        onSaved: () => { saved += 1; },
      }));
    });
    for (const [element, value] of [
      [find((el) => el.getAttribute("id") === "party-name"), "Pessoa de teste"],
      [find((el) => el.localName === "input" && propsOf(el).inputMode === "tel"), "41999990000"],
    ] as const) {
      await act(async () => {
        (propsOf(element).onChange as (event: unknown) => void)({ target: { value } });
      });
    }
  }
  async function submit() {
    const form = find((el) => el.localName === "form");
    await act(async () => {
      await (propsOf(form).onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} });
    });
  }

  await open("primeira");
  await submit();
  assert.equal(saved, 0);
  assert.ok(sent[0]?.client_action_id);
  await submit();
  assert.equal(saved, 1);
  assert.deepEqual(sent[1], sent[0]);
  await open("segunda");
  await submit();
  assert.equal(saved, 2);
  assert.ok(sent[2]?.client_action_id);
  assert.notEqual(sent[2]?.client_action_id, sent[0]?.client_action_id);
});
