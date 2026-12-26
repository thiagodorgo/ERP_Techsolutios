import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import type { EdictInput } from "../src/modules/patios/auction/auction.types";

installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditalModal } = await import("../src/modules/patios/auction/components/EditalModal");
const { registerEdict } = await import("../src/modules/patios/auction/auction.service");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;

async function change(element: MiniDomElement, value: string): Promise<void> {
  const onChange = propsOf(element).onChange as (event: unknown) => void;
  await act(async () => {
    element.value = value;
    onChange({ currentTarget: element, target: element });
  });
}

async function submit(element: MiniDomElement): Promise<void> {
  const onSubmit = propsOf(element).onSubmit as (event: unknown) => void;
  await act(async () => onSubmit({ preventDefault() {}, stopPropagation() {} }));
}

test("EditalModal envia classe canônica explícita", async () => {
  const container = document.createElement("div") as unknown as MiniDomElement;
  document.body.appendChild(container as unknown as Node);
  const received: EdictInput[] = [];
  const root = createRoot(container as unknown as HTMLElement);

  await act(async () => {
    root.render(h(EditalModal, {
      defaultRound: 1,
      busy: false,
      error: null,
      onClose() {},
      onSubmit(input: EdictInput) { received.push(input); },
    }));
  });

  const inputs = elements(container, (element) => element.localName === "input");
  const form = elements(container, (element) => element.localName === "form")[0];
  const classification = elements(container, (element) => element.localName === "select")[0];
  assert.ok(inputs[1], "referência do edital deve existir");
  assert.ok(form, "formulário do edital deve existir");
  assert.ok(classification, "classificação canônica deve existir no modal");

  await change(inputs[1], "EDITAL-2026/012");
  await submit(form);
  assert.equal(received.length, 0, "classe vazia não pode enviar o edital");
  assert.match(text(container), /classifica/i);

  await change(classification, "CONSERVED");
  assert.ok(inputs[2], "data de publicação deve existir");
  await change(inputs[2], "2026-10-05");
  await submit(form);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.classification, "CONSERVED");

  const originalFetch = globalThis.fetch;
  let sentBody: Record<string, unknown> | undefined;
  globalThis.fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await registerEdict({}, "00000000-0000-4000-8000-000000000001", received[0]!);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(sentBody?.classification, "CONSERVED", "o corpo HTTP deve carregar a classe canônica escolhida");

  await act(async () => root.unmount());
});
