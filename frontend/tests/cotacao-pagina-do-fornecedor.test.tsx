import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// Página pública da cotação. Servidor de mentira no molde da rota `GET /purchase-quotes/shared/:token`; dados sintéticos.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { SharedQuotePage } = await import("../src/pages/SharedQuotePage");
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;

const win = window as unknown as { location: { hash: string; pathname: string }; history: unknown };
let replaced: string[] = [];
win.history = { replaceState: (_: unknown, __: string, url: string) => { replaced.push(url); win.location.hash = ""; } };

let requests: { path: string; init?: RequestInit }[] = [];
let status = 200;
const data = { supplier: "Fornecedor Exemplo", title: "Cotação de pneus", total: "1700.00", items: [{ description: "Pneu 295", partNumber: null, quantity: "2", unitValue: "850.00" }] };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  requests.push({ path: String(input), init });
  return new Response(JSON.stringify(status === 200 ? { data } : { error: { code: "X", reason: "not_found", message: "Link de cotação não encontrado." } }), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

async function mount(hash: string, next = 200) {
  requests = []; replaced = []; status = next;
  win.location.hash = hash; win.location.pathname = "/cotacao";
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as never);
  await act(async () => root.render(<React.StrictMode><SharedQuotePage /></React.StrictMode>));
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const screen = () => text(container as unknown as MiniDomElement);
  const unmount = async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
  return { screen, unmount };
}

test("abre o link uma única vez, sem sessão, e tira o código da barra de endereço", async () => {
  const view = await mount("#t=codigo-ficticio");
  assert.equal(requests.length, 1, "o link é de uso único");
  assert.equal(requests[0]!.path, "/api/v1/purchase-quotes/shared/codigo-ficticio");
  assert.equal(requests[0]!.init?.credentials, "omit");
  assert.deepEqual(replaced, ["/cotacao"]);
  assert.match(view.screen(), /Cotação de pneus/);
  assert.match(view.screen(), /Fornecedor Exemplo/);
  assert.match(view.screen(), /R\$ 1\.700,00/);
  assert.match(view.screen(), /R\$ 850,00/);
  await view.unmount();
});

test("link usado, vencido ou revogado vira mensagem clara, sem texto técnico", async () => {
  const view = await mount("#t=codigo-ficticio", 404);
  assert.match(view.screen(), /Este link não vale mais/);
  assert.doesNotMatch(view.screen(), /not_found|SHARE/);
  await view.unmount();
});

test("endereço sem código não faz pedido", async () => {
  const view = await mount("");
  assert.deepEqual(requests, []);
  assert.match(view.screen(), /Este link não vale mais/);
  await view.unmount();
});
