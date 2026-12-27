import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

// B-CADSEM F20 (CA-F20-2) — a janela "Novo grupo econômico" diz em português por que o servidor recusou o grupo.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const fixture = await import("./helpers/cloud-billing.fixture");
const { GroupFormDialog } = await import("../src/modules/platform/cloud-billing/components/GroupFormDialog");
const act = React.act;
globalThis.fetch = (async () => new Response(JSON.stringify({ data: fixture.tenantPayload(fixture.CURRENT_MONTH) }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

test("recusas do grupo aparecem em português", async () => {
  const cases: ReadonlyArray<readonly [string, RegExp]> = [
    ["first_organization_required", /Escolha a primeira organização do grupo\./],
    ["platform_permission_required", /Seu perfil não pode criar grupo nem escolher o gestor dele\./],
  ];
  for (const [reason, message] of cases) {
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    const actions = { createGroup: async () => ({ ok: false, reason }) };
    await act(async () => { root.render(React.createElement(GroupFormDialog, { model: fixture.fixtureModel(), actions, onClose: () => {}, onDone: () => {} } as never)); });
    await settle();
    const name = elements(container, (el) => el.localName === "input")[0]!;
    await act(async () => (propsOf(name).onChange as (event: unknown) => void)({ currentTarget: { value: "Grupo A" }, target: { value: "Grupo A" } }));
    const organization = elements(container, (el) => el.localName === "select")[0]!;
    await act(async () => (propsOf(organization).onChange as (event: unknown) => void)({ currentTarget: { value: "t1" }, target: { value: "t1" } }));
    const create = elements(container, (el) => el.localName === "button" && text(el).trim() === "Criar grupo")[0]!;
    await act(async () => { (propsOf(create).onClick as () => void)(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.match(text(container), message, reason);
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
