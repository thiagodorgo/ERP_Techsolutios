// B-LEG-IMP-CONF (F2d-web) — o campo "Modelo do termo de liberação" nos cadastros da filial e do pátio.
// O modelo é do cadastro da filial; o pátio só tem o seu enquanto não está ligado a uma filial.

import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const FILIAL = "11111111-1111-4111-8111-111111111111";
const FILIAL_2 = "11111111-1111-4111-8111-111111111112";
const PATIO = "22222222-2222-4222-8222-222222222222";
const GRUPO = "33333333-3333-4333-8333-333333333333";
const CONTA = "44444444-4444-4444-8444-444444444444";

type Call = { readonly url: string; readonly method: string; readonly body: Record<string, unknown> };
let calls: Call[] = [];
let refuse = false;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    calls.push({ url, method, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    if (refuse) return json(422, { error: { code: "INVALID", reason: "invalid_term_template", message: "invalid term_template" } });
    return json(200, { data: url.includes("/branches") ? branchPayload() : yardPayload() });
  }
  if (url.includes("/branches")) return json(200, { data: { items: [branchPayload(), { ...branchPayload(), id: FILIAL_2, name: "Filial Norte", code: "NO-01" }], pagination: { limit: 100, offset: 0, total: 2 } } });
  return json(200, { data: { items: [], pagination: { limit: 100, offset: 0, total: 0 } } });
}) as typeof fetch;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");
const { YardFormModal } = await import("../src/modules/patios/yards/components/YardFormModal");
const { adaptBranchesResponse } = await import("../src/modules/registry/branches/branches.adapter");
const { adaptYardResponse } = await import("../src/modules/patios/yards/yards.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function branchPayload(over: Record<string, unknown> = {}) {
  return {
    id: FILIAL, name: "Filial Sul", code: "SU-01", kind: "FILIAL", parentBranchId: null, status: "active", termTemplate: "DEFAULT",
    cnpj: "11222333000181", tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: "01001000", street: "Praça da Sé",
    number: "100", complement: null, district: "Sé", city: "São Paulo", cityIbge: "3550308", state: "SP",
    createdAt: "2026-06-01T00:00:00.000Z", updatedAt: "2026-06-01T00:00:00.000Z", ...over,
  };
}
function yardPayload(over: Record<string, unknown> = {}) {
  return {
    id: PATIO, branchId: null, yardGroupId: GRUPO, name: "Pátio Central", address: "Av. das Indústrias, 1000", capacityHint: null,
    timezone: "America/Sao_Paulo", active: true, termTemplate: "DEFAULT", cityIbgeCode: "3550308", zipCode: "01001000", financialAccountId: CONTA,
    createdAt: "2026-06-01T00:00:00.000Z", updatedAt: "2026-06-01T00:00:00.000Z", ...over,
  };
}

let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
  refuse = false;
});

async function settle() {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}
async function mount(element: unknown): Promise<MiniDomElement> {
  await unmount?.();
  calls = [];
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(element as never));
  await settle();
  unmount = async () => {
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
  };
  return container;
}
function mountBranch(payload: Record<string, unknown> | null) {
  const branch = payload ? adaptBranchesResponse({ data: { items: [payload], pagination: { limit: 20, offset: 0, total: 1 } } }, "api").items[0] : null;
  return mount(React.createElement(BranchFormModal as never, { branch, context: {}, onClose: () => undefined, onSaved: () => undefined }));
}
function mountYard(payload: Record<string, unknown> | null) {
  const yard = payload ? adaptYardResponse({ data: payload }) : null;
  if (payload) assert.ok(yard, "o pátio do servidor é lido");
  const groups = [{ id: GRUPO, name: "Administrativo", active: true, createdAt: "", updatedAt: "" }];
  return mount(React.createElement(YardFormModal as never, { yard, groups, context: {}, onClose: () => undefined, onSaved: () => undefined }));
}

const LABEL = "Modelo do termo de liberação";
const HINT = "O modelo do termo vem da filial deste pátio";
function field(root: MiniDomElement): MiniDomElement | undefined {
  const label = elements(root, (element) => element.localName === "label").find((element) => text(element).startsWith(LABEL));
  return label ? elements(label, (element) => element.localName === "select")[0] : undefined;
}
function need(root: MiniDomElement): MiniDomElement {
  const select = field(root);
  assert.ok(select, `campo "${LABEL}" presente`);
  return select;
}
const options = (select: MiniDomElement) => elements(select, (element) => element.localName === "option").map((option) => [String(propsOf(option).value), text(option)]);
const byId = (root: MiniDomElement, id: string) => {
  const found = elements(root, (element) => element.getAttribute("id") === id)[0];
  assert.ok(found, `campo ${id} presente`);
  return found;
};
async function change(element: MiniDomElement, value: string) {
  await act(async () => void (propsOf(element).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}
async function submit(root: MiniDomElement) {
  const form = elements(root, (element) => element.localName === "form")[0]!;
  await act(async () => void (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

test("caso 1: os dois formulários têm o campo com as duas opções, sem termo técnico", async () => {
  for (const [name, open] of [["filial", mountBranch], ["pátio", mountYard]] as const) {
    const root = await open(null);
    const select = need(root);
    assert.deepEqual(options(select), [["DEFAULT", "Termo comum"], ["PRF", "Termo da Polícia Rodoviária Federal"]], `opções no cadastro de ${name}`);
    assert.equal(String(propsOf(select).value), "DEFAULT", `cadastro novo de ${name} começa no termo comum`);
    assert.doesNotMatch(text(root), /termTemplate|term_template|DEFAULT|template/i, `nenhum termo técnico no cadastro de ${name}`);
  }
});

test("caso 2: mudar só o modelo manda só o modelo; sem mudar, ele não viaja", async () => {
  let root = await mountYard(yardPayload());
  await change(need(root), "PRF");
  await submit(root);
  assert.equal(calls.length, 1, "um pedido do pátio");
  assert.deepEqual(calls[0]!.body, { termTemplate: "PRF" }, "o pátio manda só o modelo");

  root = await mountBranch(branchPayload());
  await submit(root);
  const untouched = calls[0]!.body;
  assert.equal("termTemplate" in untouched, false, "sem mudança, o modelo da filial não viaja");
  root = await mountBranch(branchPayload());
  await change(need(root), "PRF");
  await submit(root);
  assert.deepEqual(calls[0]!.body, { ...untouched, termTemplate: "PRF" }, "a única diferença no pedido da filial é o modelo");
});

test("caso 3: a filial com o termo da PRF abre com essa opção marcada", async () => {
  const select = need(await mountBranch(branchPayload({ termTemplate: "PRF" })));
  const value = String(propsOf(select).value);
  assert.equal(value, "PRF");
  assert.equal(options(select).find(([option]) => option === value)?.[1], "Termo da Polícia Rodoviária Federal");
});

test("caso 4: pátio com filial não mostra o campo, explica de onde vem e não manda nada", async () => {
  let root = await mountYard(yardPayload({ branchId: FILIAL, termTemplate: "PRF" }));
  assert.equal(field(root), undefined, "o campo fica escondido");
  assert.ok(text(root).includes(HINT), "a linha explica de onde vem o modelo");
  await change(byId(root, "yard-field-name"), "Pátio Central 2");
  await submit(root);
  assert.deepEqual(calls[0]!.body, { name: "Pátio Central 2" });

  // Pátio sem filial que ganha a filial no próprio formulário: passa a valer o modelo dela.
  root = await mountYard(yardPayload());
  await change(need(root), "PRF");
  await change(byId(root, "yard-field-branch"), FILIAL);
  assert.equal(field(root), undefined, "escolhida a filial, o campo sai");
  await submit(root);
  assert.deepEqual(calls[0]!.body, { branchId: FILIAL });
});

test("caso 5: a recusa do servidor vira mensagem no formulário e nada do digitado se perde", async () => {
  refuse = true;
  for (const [name, open, nameField] of [
    ["filial", () => mountBranch(branchPayload()), "branch-field-name"],
    ["pátio", () => mountYard(yardPayload()), "yard-field-name"],
  ] as const) {
    const root = await open();
    await change(byId(root, nameField), "Nome digitado");
    await change(need(root), "PRF");
    await submit(root);
    assert.equal(calls.length, 1);
    assert.ok(text(root).includes("Escolha um modelo do termo de liberação da lista."), `mensagem no cadastro de ${name}`);
    assert.equal(String(propsOf(byId(root, nameField)).value), "Nome digitado", `nome preservado no cadastro de ${name}`);
    assert.equal(String(propsOf(need(root)).value), "PRF", `modelo preservado no cadastro de ${name}`);
  }
});

test("pátio aberto sem o modelo lido não afirma 'Termo comum' nem o grava", async () => {
  const root = await mountYard(yardPayload({ termTemplate: undefined }));
  const select = need(root);
  assert.equal(String(propsOf(select).value), "");
  assert.equal(options(select)[0]?.[1], "Não carregado");
  await change(byId(root, "yard-field-name"), "Pátio Central 2");
  await submit(root);
  assert.deepEqual(calls[0]!.body, { name: "Pátio Central 2" });
});
