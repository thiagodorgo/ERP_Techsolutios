import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

// B-CADSEM F20 (CA-F20-2) — a janela "Novo grupo econômico" diz em português por que o servidor recusou o grupo.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { GroupFormDialog } = await import("../src/modules/platform/cloud-billing/components/GroupFormDialog");
const act = React.act;

test("recusas do grupo aparecem em português", async () => {
  const cases: ReadonlyArray<readonly [string, RegExp]> = [
    ["manager_required", /O grupo precisa de um gestor responsável, e esta tela ainda não permite escolhê-lo\. Nada foi criado\./],
    ["manager_not_eligible", /O gestor indicado não pode assumir o grupo/],
    ["platform_permission_required", /Seu perfil não pode criar grupo com gestor responsável\./],
  ];
  for (const [reason, message] of cases) {
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    const actions = { createGroup: async () => ({ ok: false, reason }) };
    await act(async () => { root.render(React.createElement(GroupFormDialog, { actions, onClose: () => {}, onDone: () => {} } as never)); });
    const name = elements(container, (el) => el.localName === "input")[0]!;
    await act(async () => (propsOf(name).onChange as (event: unknown) => void)({ currentTarget: { value: "Grupo A" }, target: { value: "Grupo A" } }));
    const create = elements(container, (el) => el.localName === "button" && text(el).trim() === "Criar grupo")[0]!;
    await act(async () => { (propsOf(create).onClick as () => void)(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.match(text(container), message, reason);
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
