import assert from "node:assert/strict";
import test from "node:test";

import { ACC_BANCO, button, calls, dialog, field, FINANCE, json, mount, plain, press, refuse, release, submit, type, uuid, writes, type Call, type Respond } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// B-LEG-M04-07 (07c) — nova conta a pagar, simples e em parcelas, pela página do Financeiro com os serviços reais.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");

const SUPPLIER = uuid(501);
const YARD = uuid(502);
const PERMISSIONS = [...FINANCE, "suppliers:read", "suppliers:create", "yard:read"];
// A última parcela é diferente de propósito: a tela só pode mostrar e enviar o que o servidor dividiu.
const GRID = [
  { number: 1, label: "01/03", dueDate: "2027-01-31T00:00:00.000Z", amount: 33.33 },
  { number: 2, label: "02/03", dueDate: "2027-02-28T00:00:00.000Z", amount: 33.33 },
  { number: 3, label: "03/03", dueDate: "2027-03-31T00:00:00.000Z", amount: 33.34 },
];
const server = (over: Respond = () => null): Respond => (call) => {
  const custom = over(call);
  if (custom) return custom;
  if (call.path === "/suppliers" && call.method === "GET") return json(200, { items: [{ id: SUPPLIER, name: "Oficina Delta", isActive: true }], pagination: { limit: 100, offset: 0, total: 1 } });
  if (call.path === "/yards") return json(200, { items: [{ id: YARD, name: "Pátio Norte", active: true }], pagination: { limit: 100, offset: 0, total: 1 } });
  if (call.path === "/financial-titles/next-document") return json(200, { data: { suggestion: "1235" } });
  if (call.path === "/financial-titles/installments/preview") return json(200, { data: { totalAmount: 100, installments: GRID } });
  if (call.method === "POST" && /^\/financial-titles(\/installments)?$/.test(call.path)) return json(201, { data: {} });
  return null;
};
const value = (root: Parameters<typeof plain>[0], name: string) => (propsOf(field(root, name)!) as { value?: string }).value;
const open = async (respond: Respond, permissions: readonly string[] = PERMISSIONS) => {
  const mounted = await mount(FinanceiroPage, { url: "/finance?aba=pag", permissions, respond });
  await press(button(mounted.container, "Nova conta a pagar"));
  const form = () => dialog(mounted.container)!;
  return { ...mounted, form };
};
const fill = async (form: () => Parameters<typeof plain>[0]) => {
  await type(field(form(), "fornecedor"), SUPPLIER);
  await type(field(form(), "valor"), "100,00");
  await type(field(form(), "emissao"), "2027-01-05");
  await type(field(form(), "vencimento"), "2027-01-31");
  await type(field(form(), "conta"), ACC_BANCO);
};

test("07c novo título envia grade literal e mostra prévia do servidor", async () => {
  const { container, form, unmount } = await open(server());
  await fill(form);
  await press(button(form(), "Usar o próximo número: 1235"));
  await type(field(form(), "patio"), YARD);
  await type(field(form(), "parcelas"), "3");
  assert.equal(button(form(), "Lançar 3 parcelas"), undefined, "sem prévia não lança");
  await press(button(form(), "Ver as parcelas"));
  const preview = writes()[0];
  assert.equal(preview.path, "/financial-titles/installments/preview");
  assert.deepEqual([preview.body.total_amount, preview.body.installments], [100, { count: 3, first_due_date: "2027-01-31", interval_months: 1 }]);
  assert.match(plain(form()), /Prévia: 3 parcelas, total de R\$ 100,00.*01\/03 · 31\/01\/2027 · R\$ 33,33.*02\/03 · 28\/02\/2027 · R\$ 33,33.*03\/03 · 31\/03\/2027 · R\$ 33,34/);

  await type(field(form(), "valor"), "200,00");
  assert.doesNotMatch(plain(form()), /Prévia: 3 parcelas/, "mudou o valor, a prévia não vale mais");
  await type(field(form(), "valor"), "100,00");
  const before = calls.filter((call) => call.path === "/financial-titles").length;
  assert.ok(button(form(), "Lançar 3 parcelas"), "com a prévia destes números, lança");
  await submit(elementsForm(form()));
  const sent = writes().at(-1)!;
  assert.equal(sent.path, "/financial-titles/installments");
  assert.deepEqual(sent.body.installments, [{ due_date: "2027-01-31", amount: 33.33 }, { due_date: "2027-02-28", amount: 33.33 }, { due_date: "2027-03-31", amount: 33.34 }]);
  const { client_action_id: key, installments: _grid, ...rest } = sent.body;
  assert.match(key, /\S{8,}/);
  assert.deepEqual(rest, { direction: "payable", party_type: "supplier", party_id: SUPPLIER, party_name: "Oficina Delta", issue_date: "2027-01-05", account_id: ACC_BANCO, document: "1235", yard_id: YARD, total_amount: 100 });
  assert.equal(dialog(container), undefined, "gravou: a janela fecha");
  assert.ok(calls.filter((call) => call.path === "/financial-titles").length > before, "a lista é relida");
  await unmount();
});

test("07c conta à vista: sem resposta, o reenvio repete a mesma chave; a recusa do servidor explica o que corrigir", async () => {
  const answers = [() => refuse(503, "unavailable"), () => refuse(400, "yard_id_required"), () => refuse(422, "account_not_linked_to_yard"), () => json(201, { data: {} })];
  const { container, form, unmount } = await open(server((call: Call) => (call.method === "POST" && call.path === "/financial-titles" ? answers.shift()!() : null)));
  await submit(elementsForm(form()));
  assert.match(plain(form()), /Escolha o fornecedor ou escreva quem recebe\./);
  assert.equal(writes().length, 0);
  await fill(form);
  await submit(elementsForm(form()));
  assert.match(plain(form()), /Não deu para confirmar se a conta a pagar foi gravada/);
  await submit(elementsForm(form()));
  assert.match(plain(form()), /Escolha o pátio desta conta a pagar\./);
  await submit(elementsForm(form()));
  assert.match(plain(form()), /A conta escolhida não atende este pátio/);
  assert.equal(value(form(), "valor"), "100,00", "a recusa não apaga o que foi digitado");
  await submit(elementsForm(form()));
  assert.equal(dialog(container), undefined);
  assert.equal(writes().length, 4);
  assert.equal(new Set(writes().map((call) => call.body.client_action_id)).size, 1);
  assert.deepEqual([writes()[3].body.amount, writes()[3].body.due_date], [100, "2027-01-31"]);
  await unmount();
});

test("07c lançamento rápido: a próxima conta nasce com chave nova e mantém conta, datas e classificação", async () => {
  const { form, unmount } = await open(server());
  await fill(form);
  await press(button(form(), "Salvar e lançar outra"));
  assert.match(plain(form()), /Conta de Oficina Delta lançada\. Pode lançar a próxima\./);
  assert.deepEqual([value(form(), "fornecedor"), value(form(), "valor"), value(form(), "conta"), value(form(), "vencimento")], ["", "", ACC_BANCO, "2027-01-31"]);
  await type(field(form(), "quem-recebe"), "Padaria da esquina");
  await type(field(form(), "valor"), "12,50");
  await press(button(form(), "Salvar e lançar outra"));
  const [first, second] = writes();
  assert.notEqual(first.body.client_action_id, second.body.client_action_id);
  assert.deepEqual([second.body.party_type, second.body.party_name, second.body.party_id, second.body.amount], ["other", "Padaria da esquina", undefined, 12.5]);
  await unmount();
});

test("07c um envio por vez, e a ação só existe para quem pode lançar a pagar", async () => {
  let deliver: () => void = () => undefined;
  const { form, unmount } = await open(server((call) => (call.method === "POST" && call.path === "/financial-titles" ? new Promise<Response>((resolve) => { deliver = () => resolve(json(201, { data: {} })); }) : null)));
  await fill(form);
  await submit(elementsForm(form()));
  await submit(elementsForm(form()));
  assert.equal(writes().length, 1);
  await release(() => deliver());
  await unmount();

  const readOnly = await mount(FinanceiroPage, { url: "/finance?aba=pag", permissions: PERMISSIONS.filter((item) => item !== "financial_titles:create"), respond: server() });
  assert.equal(button(readOnly.container, "Nova conta a pagar"), undefined);
  await readOnly.unmount();
  const side = await mount(FinanceiroPage, { url: "/finance?aba=pag", permissions: [...PERMISSIONS.filter((item) => item !== "financial_titles:create"), "financial_payables:create"], respond: server() });
  assert.ok(button(side.container, "Nova conta a pagar"), "a chave do lado a pagar também abre");
  await side.unmount();
});

function elementsForm(root: Parameters<typeof plain>[0]) {
  return field(root, "Nova conta a pagar");
}
