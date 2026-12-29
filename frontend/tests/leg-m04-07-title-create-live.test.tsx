import assert from "node:assert/strict";
import test from "node:test";

import { ACC_BANCO, button, calls, dialog, dom, field, FINANCE, json, mount, plain, press, refuse, release, submit, TENANT_ID, type, uuid, writes, type Call, type Respond } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// B-LEG-M04-07 (07c) — nova conta a pagar, simples e em parcelas, pela página do Financeiro com os serviços reais.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { titleAttemptsKey } = await import("../src/modules/finance/titles/title-attempts");
const { mockSession } = await import("../src/mocks/auth/context");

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

test("07c conta à vista: a conferência preserva o envio e mostra as recusas até a confirmação", async () => {
  const answers = [() => refuse(503, "unavailable"), () => refuse(400, "yard_id_required"), () => refuse(422, "account_not_linked_to_yard"), () => json(201, { data: {} })];
  const { form, unmount } = await open(server((call: Call) => (call.method === "POST" && call.path === "/financial-titles" ? answers.shift()!() : null)));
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
  assert.equal(field(form(), "valor"), undefined, "a recusa do vínculo não libera a edição de um envio incerto");
  await submit(elementsForm(form()));
  assert.match(plain(form()), /Confirmado: a conta a pagar de Oficina Delta está gravada, uma vez só/);
  assert.equal(value(form(), "valor"), "", "depois da confirmação a janela libera uma próxima conta sem reaproveitar o valor anterior");
  assert.equal(writes().length, 4);
  assert.equal(new Set(writes().map((call) => call.body.client_action_id)).size, 1);
  assert.deepEqual(writes().slice(1).map((call) => call.body), [writes()[0].body, writes()[0].body, writes()[0].body], "cada conferência preserva o corpo completo que foi digitado");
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

// O servidor de verdade: a mesma chave com o mesmo conteúdo devolve a conta que existe; chave nova cria outra. `lose` diz como
// a resposta se perde DEPOIS de gravar.
function ledger() {
  const saved = new Map<string, string>();
  const state: { lose: (() => Response | Promise<Response>) | null } = { lose: null };
  const respond = server((call) => {
    if (call.method !== "POST" || !/^\/financial-titles(\/installments)?$/.test(call.path)) return null;
    const { client_action_id: action, ...content } = call.body;
    const before = saved.get(action);
    if (before && before !== JSON.stringify(content)) return refuse(409, "client_action_conflict");
    saved.set(action, JSON.stringify(content));
    return state.lose ? state.lose() : json(before ? 200 : 201, { data: {} });
  });
  return { saved, state, respond };
}
const UNSURE = /Não deu para confirmar se a conta a pagar foi gravada/;
const reopen = async (respond: Respond, over: { readonly tenantId?: string } = {}) => {
  const mounted = await mount(FinanceiroPage, { url: "/finance?aba=pag", permissions: PERMISSIONS, respond, keep: true, ...over });
  await press(button(mounted.container, "Nova conta a pagar"));
  return { ...mounted, form: () => dialog(mounted.container)! };
};

test("07c gravou e a resposta se perdeu: fechar, reabrir e recarregar repetem a mesma chave, e a conta sai uma vez só", async () => {
  const losses: Record<string, () => Response | Promise<Response>> = {
    rede: () => Promise.reject(new TypeError("Failed to fetch")),
    "tempo esgotado": () => refuse(408, "timeout"),
    "erro do servidor": () => refuse(502, "bad_gateway"),
  };
  for (const [loss, lose] of Object.entries(losses)) {
    for (const way of ["simples", "parcelada", "rápido"] as const) {
      const where = `${way}, ${loss}`;
      const { saved, state, respond } = ledger();
      state.lose = lose;
      const first = await open(respond);
      await fill(first.form);
      if (way === "parcelada") {
        await type(field(first.form(), "parcelas"), "3");
        await press(button(first.form(), "Ver as parcelas"));
      }
      if (way === "rápido") await press(button(first.form(), "Salvar e lançar outra"));
      else await submit(elementsForm(first.form()));
      assert.match(plain(first.form()), UNSURE, where);
      assert.match(plain(first.form()), /Oficina Delta · R\$ 100,00/, where);
      assert.equal(field(first.form(), "valor"), undefined, `${where}: não se digita outra conta por cima da dúvida`);
      const sent = writes().at(-1)!;

      await press(button(first.form(), "Deixar para depois"));
      assert.equal(dialog(first.container), undefined);
      await press(button(first.container, "Nova conta a pagar"));
      assert.match(plain(first.form()), UNSURE, `${where}: reabrir não esconde a dúvida`);
      await submit(elementsForm(first.form()));
      assert.match(plain(first.form()), /O servidor ainda não respondeu/, where);
      await first.unmount();

      state.lose = null;
      const again = await reopen(respond);
      assert.match(plain(again.form()), UNSURE, `${where}: recarregar não esconde a dúvida`);
      await press(button(again.form(), "Deixar para depois"));
      await press(button(again.container, "Nova conta a pagar"));
      await submit(elementsForm(again.form()));
      assert.deepEqual([writes().at(-1)!.path, writes().at(-1)!.body], [sent.path, sent.body], `${where}: mesmo conteúdo, mesma chave`);
      assert.equal(saved.size, 1, `${where}: uma conta só`);
      assert.match(plain(again.form()), /Confirmado: a conta a pagar de Oficina Delta está gravada, uma vez só/);

      // Resolvida a dúvida, outra conta é outra: chave nova.
      await fill(again.form);
      await type(field(again.form(), "valor"), "250,00");
      await submit(elementsForm(again.form()));
      assert.equal(dialog(again.container), undefined, where);
      assert.equal(saved.size, 2, where);
      await again.unmount();
    }
  }
});

test("07c quem confere e descobre que nada foi gravado volta a digitar; o que não prova nada mantém a dúvida", async () => {
  const { saved, respond } = ledger();
  let answer: (() => Response) | null = () => refuse(503, "unavailable");
  const { container, form, unmount } = await open((call) => (answer && call.method === "POST" && call.path === "/financial-titles" ? answer() : respond(call)));
  await fill(form);
  await submit(elementsForm(form()));
  const action = writes()[0].body.client_action_id;
  // Uma falha de permissão, cadastro ou período não garante o resultado do primeiro pedido.
  for (const [status, reason] of [[403, "permission_required"], [429, "too_many_requests"], [400, "invalid_party_reference"], [400, "invalid_account_reference"], [409, "period_closed"]] as const) {
    answer = () => refuse(status, reason);
    await submit(elementsForm(form()));
    assert.match(plain(form()), UNSURE, reason);
  }
  answer = () => refuse(400, "invalid_due_date");
  await submit(elementsForm(form()));
  assert.match(plain(form()), /A conta de Oficina Delta não foi gravada\./);
  assert.equal(value(form(), "valor"), "100,00", "o que foi digitado volta");
  answer = null;
  await type(field(form(), "valor"), "130,00");
  await submit(elementsForm(form()));
  assert.equal(dialog(container), undefined);
  assert.deepEqual([...saved.values()].map((item) => JSON.parse(item).amount), [130]);
  assert.ok(writes().every((call) => call.body.client_action_id === action || call.body.amount === 130));
  await unmount();
});

test("07c o envio em dúvida é da organização e da pessoa; sem conseguir guardar, a tela não envia", async () => {
  const { state, respond } = ledger();
  state.lose = () => refuse(503, "unavailable");
  const mine = titleAttemptsKey(TENANT_ID, mockSession.user.id);
  const first = await open(respond);
  await fill(first.form);
  await submit(elementsForm(first.form()));
  await first.unmount();
  const kept = dom.storage.get(mine);
  assert.ok(kept, "guardado para esta pessoa nesta organização");

  const elsewhere = await reopen(respond, { tenantId: "outra-organizacao" });
  assert.doesNotMatch(plain(elsewhere.form()), UNSURE);
  await elsewhere.unmount();
  dom.storage.delete(mine);
  dom.storage.set(titleAttemptsKey(TENANT_ID, "outra-pessoa"), kept);
  const other = await reopen(respond);
  assert.doesNotMatch(plain(other.form()), UNSURE);

  // Outra aba deixou um envio em dúvida com esta janela já aberta: confere antes, não envia conta nova.
  await fill(other.form);
  dom.storage.set(mine, kept);
  await submit(elementsForm(other.form()));
  assert.equal(writes().length, 0);
  assert.match(plain(other.form()), UNSURE);
  await other.unmount();

  const full = await open(respond);
  await fill(full.form);
  const storage = window.localStorage as unknown as { setItem: (key: string, value: unknown) => void };
  const { setItem } = storage;
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  try {
    await submit(elementsForm(full.form()));
  } finally {
    storage.setItem = setItem;
  }
  assert.equal(writes().length, 0);
  assert.match(plain(full.form()), /não guardou o registro do envio, por isso a conta não foi enviada/);
  await full.unmount();
});

function elementsForm(root: Parameters<typeof plain>[0]) {
  return field(root, "Nova conta a pagar");
}
