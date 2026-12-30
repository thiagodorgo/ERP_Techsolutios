import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M02-15 15d — contagem declarada × achada por tipo e código antigo, sem registro aberto (T-15cb-O1: 3 × 0).

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { LegacyOriginCountersButton } = await import("../src/modules/legacy-archive/components/LegacyOriginCounters");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

let replies: { readonly status: number; readonly data?: unknown[] }[] = [];
let urls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  urls.push(String(input));
  const reply = replies.shift() ?? { status: 404 };
  const body = reply.status === 200 ? { data: reply.data } : { error: { message: "segredo interno" } };
  return new Response(JSON.stringify(body), { status: reply.status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const KEYS = ["legacy_archive:read", "legacy_archive:read_yard"];

async function mount(permissions: string[] = KEYS) {
  urls = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(React.createElement(LegacyOriginCountersButton, { context: { permissions, tenantId: "org-1" } })));
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const event = { preventDefault() {}, stopPropagation() {} };
const find = (root: MiniDomElement, tag: string, name?: RegExp) => elements(root, (el) => el.localName === tag && (!name || name.test(text(el))))[0]!;
async function fire(node: MiniDomElement, handler: "onClick" | "onSubmit" | "onChange", payload: unknown = event) {
  await act(async () => (propsOf(node)[handler] as (value: unknown) => void)(payload));
  await settle();
}

async function open(view: Awaited<ReturnType<typeof mount>>, code: string) {
  await fire(find(view.container, "button", /Conferir arquivos antigos/), "onClick");
  await fire(find(view.container, "input"), "onChange", { target: { value: code } });
}

test("três declaradas e nenhuma achada aparecem sem registro aberto", async () => {
  replies = [{ status: 200, data: [{ source_system: "patio_legacy", source_table: "vistoriacarro", source_key: "77", counter_column: "vef_nome_foto_adicional", declared: 3, found: 0, difference: 3 }] }];
  const view = await mount();
  assert.equal(elements(view.container, (el) => el.localName === "input").length, 0, "nenhum campo no meio da página antes de abrir");
  await open(view, " 77 ");
  await fire(find(view.container, "form"), "onSubmit");
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /\/legacy-archive\/media-counters\?sourceSystem=patio_legacy&sourceTable=vistoriacarro&sourceKey=77$/);
  assert.match(text(view.container), /Fotos adicionais: o sistema antigo declarava 3; foram achados 0 arquivos\./);
  assert.doesNotMatch(text(view.container), /patio_legacy|vef_|source_/);
  await view.unmount();
});

test("404 é vazio, 403 é acesso não permitido e erro tem nova tentativa", async () => {
  replies = [{ status: 404 }];
  const view = await mount();
  await open(view, "1");
  await fire(find(view.container, "form"), "onSubmit");
  assert.match(text(view.container), /Nenhuma contagem de arquivos para este código/);
  replies = [{ status: 403 }];
  await fire(find(view.container, "form"), "onSubmit");
  assert.match(text(view.container), /Acesso não permitido/);
  assert.doesNotMatch(text(view.container), /segredo interno|Nenhuma contagem/);
  replies = [{ status: 500 }, { status: 404 }];
  await fire(find(view.container, "form"), "onSubmit");
  assert.match(text(view.container), /Não foi possível consultar/);
  await fire(find(view.container, "button", /Tentar de novo/), "onClick");
  assert.match(text(view.container), /Nenhuma contagem/);
  await view.unmount();
});

test("sem as duas permissões não há botão nem pedido", async () => {
  const view = await mount(["legacy_archive:read"]);
  assert.equal(elements(view.container, (el) => el.localName === "button").length, 0);
  assert.equal(urls.length, 0);
  await view.unmount();
});
