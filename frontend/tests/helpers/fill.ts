import assert from "node:assert/strict";

import { elements, propsOf, type MiniDomNode } from "./mini-dom";
import { dom, release } from "./finance-live";

// Preenche um campo da tela montada por `finance-live`: chama o `onChange` real com o valor, como o navegador.
export const byId = (root: MiniDomNode, id: string) =>
  elements(root, (el) => el.getAttribute("id") === id || (el as unknown as { id?: string }).id === id)[0];

export const byLabel = (root: MiniDomNode, label: string, tag: "input" | "select") => {
  const wrapper = elements(root, (el) => el.localName === "label" && el.textContent.startsWith(label))[0];
  return wrapper ? elements(wrapper, (el) => el.localName === tag)[0] : undefined;
};

export async function change(el: ReturnType<typeof byId>, target: { readonly value?: string; readonly checked?: boolean }) {
  assert.ok(el, "campo não encontrado");
  const handler = propsOf(el).onChange as ((event: unknown) => void) | undefined;
  assert.equal(typeof handler, "function", `onChange ausente em <${el.localName}>`);
  await release(() => handler!({ target, currentTarget: target }));
}

export async function submit(root: MiniDomNode) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário não encontrado em " + String(Boolean(dom)));
  await release(() => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
}
