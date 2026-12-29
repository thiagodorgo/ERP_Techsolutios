// B-MAPA-AWS F7 — sugestão de endereço: mínimo de 4 letras, espera, teclado, vazio, erro e resposta atrasada.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AddressSuggestInput, ADDRESS_SUGGEST_DEBOUNCE_MS } = await import("../src/components/patterns/AddressSuggestInput");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const wait = async (ms = ADDRESS_SUGGEST_DEBOUNCE_MS + 60) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

const calls: string[] = [];
const held: Array<() => void> = [];
let mode: "ok" | "empty" | "down" | "forbidden" | "disabled" = "ok";
let hold = false;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), "http://localhost");
  const q = url.searchParams.get("q") ?? "";
  calls.push(q);
  const chosen = mode;
  if (hold) await new Promise<void>((resolve) => held.push(resolve));
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (chosen === "forbidden") return reply(403, { error: { code: "FORBIDDEN", message: "x" } });
  if (chosen === "down") return reply(503, { error: { code: "X", message: "x" } });
  if (chosen === "disabled") return reply(200, { data: { suggestions: [], reason: "disabled" } });
  return reply(200, { data: { suggestions: chosen === "empty" ? [] : [{ suggestionId: "a", label: `${q} Norte` }, { suggestionId: "b", label: `${q} Sul` }] } });
}) as typeof fetch;

let current = "";
function Form({ tenantId = "org-a", initial = "" }: { tenantId?: string; initial?: string }) {
  const [value, setValue] = React.useState(initial);
  current = value;
  return React.createElement(AddressSuggestInput, { context: { tenantId, token: "t" }, label: "Endereço de origem", value, onChange: setValue });
}

async function mount(initial = "") {
  calls.length = 0;
  held.length = 0;
  mode = "ok";
  hold = false;
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  await act(async () => root.render(React.createElement(Form, { initial })));
  const input = () => elements(host, (el) => el.tagName === "INPUT")[0]!;
  const handler = (name: string) => propsOf(input())[name] as (event: unknown) => void;
  return {
    host,
    type: async (value: string) => act(async () => handler("onChange")({ target: { value } })),
    key: async (key: string) => {
      let prevented = false;
      await act(async () => handler("onKeyDown")({ key, preventDefault: () => { prevented = true; }, stopPropagation: () => undefined }));
      return prevented;
    },
    blur: async () => act(async () => handler("onBlur")({})),
    options: (): MiniDomElement[] => elements(host, (el) => el.getAttribute("role") === "option"),
    switchOrg: async () => act(async () => root.render(React.createElement(Form, { tenantId: "org-b", initial }))),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); },
  };
}

test("T-W07 só busca com 4 letras, depois da espera, e nunca ao abrir com endereço pronto", async () => {
  const page = await mount("Rua gravada");
  try {
    await wait();
    assert.deepEqual(calls, []);
    await page.type("Rua");
    await wait();
    assert.deepEqual(calls, [], "3 letras não buscam");
    await page.type("Rua A");
    await wait(80);
    assert.deepEqual(calls, [], "antes da espera não busca");
    await page.type("Rua Au");
    await wait();
    assert.deepEqual(calls, ["Rua Au"]);
    assert.equal(page.options().length, 2);
  } finally { await page.unmount(); }
});

test("teclado escolhe a sugestão, sem nova consulta; Escape fecha", async () => {
  const page = await mount();
  try {
    await page.type("Rua A");
    await wait();
    assert.equal(await page.key("Enter"), false, "sem item marcado o Enter segue para o formulário");
    await page.key("ArrowDown");
    await page.key("ArrowDown");
    await page.key("ArrowUp");
    await page.key("ArrowUp");
    assert.equal(await page.key("Enter"), true);
    assert.equal(current, "Rua A Sul");
    assert.equal(page.options().length, 0);
    await wait();
    assert.deepEqual(calls, ["Rua A"]);
    await page.type("Rua B");
    await wait();
    await page.key("Escape");
    assert.equal(page.options().length, 0);
    assert.equal(current, "Rua B", "o digitado fica");
  } finally { await page.unmount(); }
});

test("vazio, falha, sem acesso e desligado", async () => {
  const page = await mount();
  try {
    for (const [next, message] of [["empty", /Nenhum endereço encontrado/], ["down", /Não foi possível sugerir/], ["forbidden", /seu acesso não inclui/]] as const) {
      mode = next;
      await page.type(`Rua ${next}`);
      await wait();
      assert.match(text(page.host), message);
      assert.equal(page.options().length, 0);
    }
    mode = "disabled";
    await page.type("Rua nada");
    await wait();
    assert.equal(text(page.host).replace("Endereço de origem", ""), "");
  } finally { await page.unmount(); }
});

test("resposta atrasada de outro texto ou de outra organização é descartada", async () => {
  const page = await mount();
  try {
    hold = true;
    await page.type("Rua velha");
    await wait();
    hold = false;
    await page.type("Rua nova");
    await wait();
    await act(async () => held.shift()!());
    await wait(20);
    assert.deepEqual(page.options().map((option) => text(option)), ["Rua nova Norte", "Rua nova Sul"]);
    hold = true;
    await page.type("Rua outra");
    await wait();
    hold = false;
    await page.switchOrg();
    await act(async () => held.shift()!());
    await wait(20);
    assert.equal(page.options().length, 0, "a resposta da organização anterior não aparece");
  } finally { await page.unmount(); }
});
