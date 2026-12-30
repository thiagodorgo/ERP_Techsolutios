import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");
const { adaptBranchResponse } = await import("../src/modules/registry/branches/branches.adapter");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cnpj = "11222333000181";
const lookupId = "00000000-0000-4000-8000-000000000001";
const branch = adaptBranchResponse({ data: {
  id: "filial", name: "Filial gravada", code: "F01", kind: "FILIAL", cnpj,
  tradeName: "Fantasia gravado", postalCode: "80010000", street: "Rua Um", number: "1",
  district: "Centro", city: "Curitiba", state: "PR",
} });
assert.ok(branch);

function json(status: number, body: object) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function mount(t: TestContext, allowed: boolean) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  });
  await act(async () => root.render(createElement(BranchFormModal, {
    branch, context: { permissions: allowed ? ["branches:update"] : [] },
    onSaved() {}, onClose() {},
  })));
  const find = (predicate: (node: MiniDomElement) => boolean) => elements(container, predicate)[0];
  return { container, find, button: (label: string) => find((node) => node.localName === "button" && text(node).trim() === label) };
}

async function invoke(element: MiniDomElement | undefined, event: string, argument: object = {}) {
  assert.ok(element, `Controle ausente para ${event}`);
  const handler = propsOf(element)[event] as (argument: object) => unknown;
  await act(async () => { await handler(argument); });
}

function installFetch(t: TestContext, handler: typeof fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => { globalThis.fetch = original; });
}

test("T-R25/T-R26 consulta com DV, compara valores e envia somente o campo escolhido", async (t) => {
  const writes: unknown[] = [];
  installFetch(t, async (input, init) => {
    const path = String(input);
    if (path.endsWith("/branches/receita-lookup")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { cnpj });
      return json(200, { data: {
        lookupId, cnpj, status: "FOUND", checkedAt: "2026-12-29T15:30:00Z",
        result: {
          legalName: "Nome consultado", tradeName: "Fantasia consultado",
          address: { street: "Rua Dois" },
          primaryCnae: { code: "5229", description: "Estacionamento" },
          situation: { status: "BAIXADA", statusDate: "2026-12-28" },
        },
        usage: { used: 8, limit: 10, remaining: 2, nearLimit: true }, cached: false,
      } });
    }
    assert.ok(path.endsWith("/branches/filial"), path);
    if (init?.method === "PATCH") writes.push(JSON.parse(String(init.body)));
    return json(200, { data: branch });
  });
  const { button, find, container } = await mount(t, true);
  const document = find((node) => node.getAttribute("id") === "branch-field-cnpj");
  await invoke(document, "onChange", { target: { value: "11222333000182" } });
  const lookupButton = button("Pesquisar na Receita");
  assert.ok(lookupButton, "a ação de pesquisa deve aparecer para quem tem permissão");
  assert.equal(propsOf(lookupButton).disabled, true);
  await invoke(document, "onChange", { target: { value: cnpj } });
  await invoke(button("Pesquisar na Receita"), "onClick");
  assert.match(text(container), /Receita Federal via Serpro/);
  assert.match(text(container), /Estacionamento/);
  assert.match(text(container), /Limite mensal.*próximo/i);
  assert.deepEqual(writes, []);
  await invoke(find((node) => node.getAttribute("aria-label") === "Aplicar nome fantasia"), "onChange", { target: { checked: true } });
  const selectStreet = () => find((node) => node.getAttribute("aria-label") === "Aplicar logradouro");
  const streetInput = () => find((node) => node.getAttribute("id") === "address-logradouro");
  await invoke(selectStreet(), "onChange", { target: { checked: true } });
  assert.equal(propsOf(streetInput()!).value, "Rua Dois");
  await invoke(selectStreet(), "onChange", { target: { checked: false } });
  assert.equal(propsOf(streetInput()!).value, "Rua Um");
  await invoke(find((node) => node.getAttribute("aria-label") === "Aplicar situação na Receita"), "onChange", { target: { checked: true } });
  await invoke(find((node) => node.localName === "form"), "onSubmit", { preventDefault() {} });
  assert.deepEqual(writes, [{ tradeName: "Fantasia consultado", receitaLookupId: lookupId }]);
});

test("T-R27/T-R28 consulta recusada oculta a ação e mantém o preenchimento manual", async (t) => {
  let response = 503;
  installFetch(t, async (input) => {
    assert.ok(String(input).endsWith("/branches/receita-lookup"));
    return json(response, { error: { code: "RECEITA_UNAVAILABLE" } });
  });
  const view = await mount(t, true);
  for (const [status, message] of [
    [503, /preencha à mão/i], [429, /Limite mensal de consultas atingido/],
    [404, /Isso não significa que o CNPJ não existe/], [422, /Confira os números do CNPJ/],
  ] as const) {
    response = status;
    await invoke(view.button("Pesquisar na Receita"), "onClick");
    assert.match(text(view.container), message);
  }
  response = 403;
  await invoke(view.button("Pesquisar na Receita"), "onClick");
  assert.equal(view.button("Pesquisar na Receita"), undefined);
  assert.ok(view.button("Salvar alterações"));
  const withoutPermission = await mount(t, false);
  assert.equal(withoutPermission.button("Pesquisar na Receita"), undefined);
});


test("uma resposta de consulta anterior não volta quando o CNPJ muda", async (t) => {
  let respond: (response: Response) => void = () => undefined;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  installFetch(t, async () => response);

  const view = await mount(t, true);
  const lookup = view.button("Pesquisar na Receita");
  assert.ok(lookup);
  let pending: Promise<unknown> | undefined;
  await act(async () => {
    pending = (propsOf(lookup).onClick as () => Promise<unknown>)();
  });
  assert.ok(view.button("Pesquisando…"));
  await invoke(view.find((node) => node.getAttribute("id") === "branch-field-cnpj"), "onChange", {
    target: { value: "12345678000195" },
  });
  await act(async () => {
    respond(json(200, { data: {
      lookupId, cnpj, status: "FOUND", checkedAt: "2026-12-29T15:30:00Z",
      result: { legalName: "Empresa da pesquisa anterior", situation: { status: "ATIVA", statusDate: "2026-12-28" } },
    } }));
    await pending;
  });
  assert.doesNotMatch(text(view.container), /Empresa da pesquisa anterior|Receita Federal via Serpro/);
  assert.ok(view.button("Pesquisar na Receita"));
});
