import assert from "node:assert/strict";
import test from "node:test";
import { installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PlatformAppMapCard } = await import("../src/modules/platform/pages/PlatformAppMapCard");

test("C-NAV-W01: cartão usa o aviso curto de rota determinado no contrato vigente", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ data: { groups: [], options: [] } })) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => { root.render(React.createElement(PlatformAppMapCard)); });
    assert.match(text(container), /Rota para carro\. Confira altura, largura e peso\./);
    assert.doesNotMatch(text(container), /Não considera altura|Escolha a navegação para cada/);
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = previous;
  }
});
