import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const { doc } = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PartyFormModal } = await import("../src/modules/registry/parties/components/PartyFormModal");
const settle = async () => { for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

test("Nova pessoa: faltou contato ou o motivo do documento, a janela avisa e o botão de salvar continua valendo", async () => {
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // A procura de parecidos também é POST e sai sozinha depois de uma pausa na digitação: conta só o cadastro.
    if (init?.method === "POST" && !String(input).endsWith("/parties/similar")) sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ data: init?.method === "POST" ? {} : [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  let saved = 0;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(PartyFormModal, { context: { tenantId: "org-1" }, onClose: () => undefined, onSaved: () => { saved += 1; } })));

  const pick = (tag: string, label: RegExp) => elements(host, (el) => el.localName === tag && label.test(text(el.parentNode as MiniDomElement).trim()))[0]!;
  const type = (el: MiniDomElement, value: string) => React.act(async () => { (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }); });
  const submit = async () => {
    await React.act(async () => { (propsOf(elements(host, (el) => el.localName === "form")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }); });
    await settle();
  };
  const saveIsReady = () => {
    const button = elements(host, (el) => el.localName === "button" && propsOf(el).type === "submit")[0]!;
    assert.equal(text(button), "Salvar pessoa");
    assert.equal(Boolean(propsOf(button).disabled), false);
  };

  await type(pick("input", /^Nome \*/), "Pessoa Nova");
  await type(pick("select", /^Documento \*/), "NONE");
  await submit();
  assert.match(text(host), /Escreva por que o documento falta/);
  saveIsReady();

  await type(pick("input", /^Por que falta o documento/), "Documento extraviado");
  await submit();
  assert.match(text(host), /Informe um telefone ou um e-mail/);
  saveIsReady();
  assert.equal(sent.length, 0, "nada vai ao servidor enquanto falta critério");

  await type(pick("input", /^Telefone/), "11987654321");
  await submit();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.document_absence_reason, "Documento extraviado");
  assert.equal(saved, 1);
  await React.act(async () => root.unmount());
});
