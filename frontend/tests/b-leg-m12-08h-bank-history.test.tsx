import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { installMiniDom, elements, text, propsOf } = await import("./helpers/mini-dom");
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");

const { ApiError } = await import("../src/services/api/client");
const { adaptHistoryCategoriesResponse } = await import("../src/modules/finance/classifications/financial-categories.adapter");
const { historyCategoriesPath } = await import("../src/modules/finance/classifications/financial-categories.service");
const { adaptFinancialEntryResponse } = await import("../src/modules/finance/entries/financial-entries.adapter");
const { payPayloadFor, newClientActionId } = await import("../src/modules/finance/entries/useFinanceActions");
const { BaixaForm } = await import("../src/modules/finance/entries/components/BaixaForm");
const { LancamentoAvulsoForm } = await import("../src/modules/finance/entries/components/LancamentoAvulsoForm");
const { emptyFinancialSummary } = await import("../src/modules/finance/dashboard/financial-summary.types");
const { AGGREGATE_KEYS, FinanceiroViewA } = await import("../src/modules/finance/pages/views/FinanceiroViewA");
const { FinanceiroViewB } = await import("../src/modules/finance/pages/views/FinanceiroViewB");
const { FinanceiroViewC } = await import("../src/modules/finance/pages/views/FinanceiroViewC");

type MiniDomElement = import("./helpers/mini-dom").MiniDomElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));

const HISTORY_PAGE = fixture("b-leg-m12-08h-history-categories-page.json");
const HISTORY_INVALID = fixture("b-leg-m12-08h-history-categories-invalid.json");
const ENTRY_FIXTURE = fixture("b-leg-m12-08h-entry.json");
const ENTRY_INVALID = fixture("b-leg-m12-08h-entry-invalid.json");

const ACCOUNTS = [
  { id: "acc-1", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 0, bankName: null, active: true, createdAt: "" },
  { id: "acc-old", name: "Conta encerrada", kind: "bank", currency: "BRL", openingBalance: 0, bankName: null, active: false, createdAt: "" },
] as const;

const HISTORY_ITEMS = (adaptHistoryCategoriesResponse(HISTORY_PAGE, "api")).items;
const HISTORY = {
  items: HISTORY_ITEMS,
  loading: false,
  error: null,
  forbidden: false,
};

const TITLE = {
  id: "t-1",
  direction: "receivable",
  partyType: "customer",
  partyName: "Transportes Alfa",
  document: "NF 1001",
  category: "Serviços",
  description: null,
  amount: 1500,
  currency: "BRL",
  issueDate: null,
  dueDate: "2026-10-10",
  paidAmount: 500,
  status: "partially_paid",
  competencia: "2026-10",
  accountId: null,
  workOrderId: "wo-77",
  overdue: true,
  active: true,
  createdAt: "2026-10-01T12:00:00.000Z",
} as const;

function byInput(container: MiniDomElement, name: string): MiniDomElement {
  const found = elements(container, (el) => el.localName === "input" && (propsOf(el).name as string | undefined) === name)[0];
  assert.ok(found, `campo input name=${name} ausente`);
  return found;
}

function byName(container: MiniDomElement, name: string): MiniDomElement {
  const found = elements(container, (el) => el.getAttribute("name") === name)[0];
  assert.ok(found, `campo name=${name} ausente`);
  return found;
}

function formOf(container: MiniDomElement): MiniDomElement {
  return elements(container, (el) => el.localName === "form")[0];
}

async function change(el: MiniDomElement, value: string) {
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } });
  });
}

async function submit(form: MiniDomElement) {
  await act(async () => {
    (propsOf(form).onSubmit as (event: { preventDefault: () => void }) => void)({ preventDefault() {} });
  });
  await settle();
}

async function mount(node: unknown) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node as never));
  return {
    container,
    rerender: async (next: unknown) => {
      await act(async () => root.render(next as never));
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function click(el: MiniDomElement) {
  await act(async () => {
    (propsOf(el).onClick as (event: unknown) => void)({});
  });
  await settle();
}

function buttonByText(root: MiniDomElement, label: string): MiniDomElement {
  const found = elements(root, (el) => el.localName === "button" && text(el).includes(label))[0];
  assert.ok(found, `botão "${label}" ausente`);
  return found;
}

// -----------------------------------------------------------------------------------------------------
// T-22
// -----------------------------------------------------------------------------------------------------

test("T-22 serviço de históricos pagina no servidor com kind=HISTORICO, ativo e limite 100", () => {
  const path = historyCategoriesPath(0);
  assert.match(path, /^\/financial-categories\?/);
  assert.match(path, /kind=HISTORICO/);
  assert.match(path, /is_active=true/);
  assert.match(path, /limit=100/);
  assert.match(path, /offset=0/);
  const page = historyCategoriesPath(200);
  assert.match(page, /offset=200/);
});

test("T-23 adapter da lista fechada aceita só a allowlist e não fabrica opção", () => {
  const valid = adaptHistoryCategoriesResponse(HISTORY_PAGE, "api");
  assert.equal(valid.items.length, 2);
  assert.deepEqual(
    valid.items.map((item) => [item.id, item.kind, item.isActive, item.isGlobal]),
    [
      ["cat-historico-1", "HISTORICO", true, false],
      ["cat-historico-2", "HISTORICO", true, true],
    ],
  );
  const invalid = adaptHistoryCategoriesResponse(HISTORY_INVALID, "api");
  assert.deepEqual(invalid.items, [], "item sem name e item ORIGEM não viram opção de histórico");
});

test("T-30 adapter de lançamento lê financialCategoryId e mantém category separado", () => {
  const entry = adaptFinancialEntryResponse(ENTRY_FIXTURE);
  assert.ok(entry);
  assert.equal(entry.financialCategoryId, "cat-historico-1");
  assert.equal(entry.category, "memo-livre");
  assert.equal(adaptFinancialEntryResponse(ENTRY_INVALID), null, "forma inválida não vira lançamento");
});

// -----------------------------------------------------------------------------------------------------
// T-24
// -----------------------------------------------------------------------------------------------------

test("T-24 payPayloadFor envia financial_category_id com o mesmo client_action_id", () => {
  const body = payPayloadFor({ accountId: "acc-1", amountText: "1.000,00", date: "2026-12-13", method: "pix", financialCategoryId: "cat-historico-1" }, "cid-1");
  assert.deepEqual(body, {
    account_id: "acc-1",
    amount: 1000,
    payment_method: "pix",
    occurred_at: "2026-12-13",
    client_action_id: "cid-1",
    financial_category_id: "cat-historico-1",
  });
  assert.equal(payPayloadFor({ accountId: "acc-1", amountText: "10", date: "2026-12-13", method: "pix", financialCategoryId: "" }, "cid"), null, "sem histórico não envia");
  assert.equal(newClientActionId().length > 0, true);
});

test("T-24 BaixaForm declara carregando, erro, proibido e vazio; com lista exige a escolha", () => {
  const render = (history: unknown) =>
    renderToStaticMarkup(
      React.createElement(BaixaForm, {
        title: TITLE,
        accounts: ACCOUNTS,
        initialAccountId: "acc-1",
        canUnlinkCheque: false,
        canCancelCheque: false,
        actions: { pay: async () => TITLE, rereadTitle: async () => TITLE, listPendingCheques: async () => [], unlinkCheque: async () => { throw new Error("não usado"); }, cancelCheque: async () => { throw new Error("não usado"); } },
        history,
        onDone: () => undefined,
        onClose: () => undefined,
      }),
    );
  assert.match(render({ ...HISTORY, loading: true }), /Carregando históricos…/);
  assert.match(render({ ...HISTORY, forbidden: true }), /não pode consultar os históricos/);
  assert.match(render({ ...HISTORY, error: "falhou" }), /falhou/);
  assert.match(render({ ...HISTORY, items: [] }), /Nenhum histórico ativo disponível/);
  const html = render(HISTORY);
  assert.match(html, /<option value="cat-historico-1">Venda à vista<\/option>/);
  assert.match(html, /Escolha o histórico/);
});

// -----------------------------------------------------------------------------------------------------
// T-25
// -----------------------------------------------------------------------------------------------------

test("T-25 falha da baixa conserva releitura, não mente sucesso e reenvio conserva idempotência e histórico", async () => {
  const payCalls: unknown[] = [];
  let rereads = 0;
  const m = await mount(
    React.createElement(BaixaForm, {
      title: TITLE,
      accounts: ACCOUNTS,
      initialAccountId: "acc-1",
      canUnlinkCheque: false,
      canCancelCheque: false,
      actions: {
        pay: async (titleId: string, payload: unknown) => {
          payCalls.push(payload);
          if (payCalls.length === 1) throw new ApiError(422, "x", "FINANCIAL_ENTRY_UNPROCESSABLE", "payment_declined");
          return { ...TITLE, paidAmount: 1500, status: "paid" };
        },
        rereadTitle: async () => {
          rereads += 1;
          return TITLE;
        },
        listPendingCheques: async () => [],
        unlinkCheque: async () => { throw new Error("não usado"); },
        cancelCheque: async () => { throw new Error("não usado"); },
      },
      history: HISTORY,
      onDone: () => undefined,
      onClose: () => undefined,
    }),
  );
  try {
    const form = formOf(m.container);
    await change(byName(m.container, "historico"), "cat-historico-1");
    await submit(form);
    assert.equal(rereads, 1, "a falha tem de reler o título para não mentir sucesso");
    assert.match(text(m.container), /Registrar recebimento/, "o formulário precisa continuar aberto para o reenvio");
    assert.doesNotMatch(text(m.container), /Recebimento registrado/, "falha nunca vira sucesso");

    await submit(formOf(m.container));
    assert.equal(payCalls.length, 2);
    const first = payCalls[0] as { client_action_id: string; financial_category_id: string };
    const second = payCalls[1] as { client_action_id: string; financial_category_id: string };
    assert.equal(second.client_action_id, first.client_action_id, "reenvio conserva a MESMA identificação de idempotência");
    assert.equal(second.financial_category_id, "cat-historico-1", "reenvio conserva o histórico escolhido");
    assert.match(text(m.container), /Recebimento registrado/);
  } finally {
    await m.unmount();
  }
});

// -----------------------------------------------------------------------------------------------------
// T-26 / T-27
// -----------------------------------------------------------------------------------------------------

function avulsoProps(onCreate: (payload: unknown) => Promise<unknown>, onCreated: (entry: unknown) => void, onUncertain: () => void = () => undefined) {
  return {
    accounts: ACCOUNTS,
    history: HISTORY,
    onCreate,
    onCreated,
    onUncertain,
    onClose: () => undefined,
  };
}

test("T-26 lançamento avulso valida os campos e envia o corpo correto, repetindo o client_action_id no retry", async () => {
  const calls: unknown[] = [];
  const created: unknown[] = [];
  const m = await mount(
    React.createElement(LancamentoAvulsoForm, avulsoProps(
      async (payload) => {
        calls.push(payload);
        if (calls.length === 1) throw new ApiError(422, "x", "FINANCIAL_ENTRY_UNPROCESSABLE", "invalid_account_reference");
        return { entry: ENTRY_FIXTURE.data, replayed: false };
      },
      (entry) => { created.push(entry); },
    )),
  );
  try {
    let form = formOf(m.container);
    // Sem conta: valida sem chamar onCreate.
    await submit(form);
    assert.equal(calls.length, 0, "falta de conta não pode montar corpo nem chamar o serviço");
    assert.match(text(m.container), /Escolha a conta do lançamento/);

    await change(byName(m.container, "conta"), "acc-1");
    await change(byInput(m.container, "valor"), "10,00");
    form = formOf(m.container);
    await submit(form);
    assert.equal(calls.length, 0, "falta de histórico não pode montar corpo nem chamar o serviço");
    assert.match(text(m.container), /Escolha o histórico bancário/);

    await change(byName(m.container, "historico"), "cat-historico-1");
    form = formOf(m.container);
    await submit(form);
    assert.equal(calls.length, 1, "corpo válido chama o serviço");
    const first = calls[0] as { account_id: string; amount: number; direction: string; payment_method: string; financial_category_id: string; client_action_id: string };
    assert.equal(first.account_id, "acc-1");
    assert.equal(first.amount, 10);
    assert.equal(first.direction, "in");
    assert.equal(first.payment_method, "pix");
    assert.equal(first.financial_category_id, "cat-historico-1");

    await submit(formOf(m.container));
    assert.equal(calls.length, 2);
    const second = calls[1] as { client_action_id: string; financial_category_id: string };
    assert.equal(second.client_action_id, first.client_action_id, "retry conserva o MESMO client_action_id");
    assert.equal(second.financial_category_id, "cat-historico-1");
    assert.equal(created.length, 1, "sucesso no retry chama onCreated uma única vez");
  } finally {
    await m.unmount();
  }
});

test("T-27 sucesso avulso aciona onCreated (gatilho de refresh); falha mantém o formulário e não fecha o modal", async () => {
  const created: unknown[] = [];
  let closeCalls = 0;
  let fail = true;
  const onCreate = async (payload: unknown) => {
    if (fail) throw new ApiError(500, "x", "INTERNAL", "boom");
    return { entry: { ...ENTRY_FIXTURE.data, id: payload && (payload as { client_action_id: string }).client_action_id }, replayed: false };
  };
  const onCreated = (entry: unknown) => { created.push(entry); };
  const m = await mount(
    React.createElement(LancamentoAvulsoForm, { ...avulsoProps(onCreate, onCreated), onClose: () => { closeCalls += 1; } }),
  );
  try {
    await change(byName(m.container, "conta"), "acc-1");
    await change(byInput(m.container, "valor"), "10,00");
    await change(byName(m.container, "historico"), "cat-historico-1");
    let form = formOf(m.container);
    await submit(form);
    assert.deepEqual(created, [], "falha não aciona refresh");
    assert.equal(closeCalls, 0, "falha mantém o modal aberto (não chama onClose)");
    assert.ok(formOf(m.container), "falha mantém o formulário aberto");
    assert.match(text(m.container), /lançamento avulso/i);

    fail = false;
    form = formOf(m.container);
    await submit(form);
    assert.equal(created.length, 1, "sucesso aciona onCreated/refresh");
    assert.equal(closeCalls, 0, "o componente avulso delega o fechamento ao onCreated");
    assert.equal((created[0] as { financial_category_id: string }).financial_category_id, "cat-historico-1");
  } finally {
    await m.unmount();
  }
});

// -----------------------------------------------------------------------------------------------------
// T-11 (B-GRV-AVULSO-REENVIO) — reenvio do lançamento avulso: replay avisa sem duplicar (E-01), 409
// `client_action_conflict` traduz a mensagem da lista fechada, falha de rede chama onUncertain sem fechar.
// -----------------------------------------------------------------------------------------------------

test("T-11 reenvio avulso: replay avisa sem duplicar, conflito traduz a mensagem fechada, rede chama onUncertain", async () => {
  const calls: unknown[] = [];
  const created: unknown[] = [];
  let uncertainCalls = 0;
  const m = await mount(
    React.createElement(LancamentoAvulsoForm, avulsoProps(
      async (payload) => {
        calls.push(payload);
        if (calls.length === 3) throw new ApiError(409, "x", "FINANCIAL_ENTRY_CONFLICT", "client_action_conflict");
        if (calls.length === 4) throw new Error("network down");
        return { entry: ENTRY_FIXTURE.data, replayed: true };
      },
      (entry) => { created.push(entry); },
      () => { uncertainCalls += 1; },
    )),
  );
  try {
    // (a) REPLAY: o servidor respondeu 200 `replayed: true` — a mesma chave de envio já estava registrada.
    await change(byName(m.container, "conta"), "acc-1");
    await change(byInput(m.container, "valor"), "10,00");
    await change(byName(m.container, "historico"), "cat-historico-1");
    await submit(formOf(m.container));

    assert.deepEqual(created, [], "replay não aciona onCreated: nada novo foi gravado");
    assert.equal(uncertainCalls, 0, "replay é resposta confirmada, não incerteza");
    assert.match(text(m.container), /Este lançamento já estava gravado; nada foi duplicado\./, "aviso E-01 visível");
    buttonByText(m.container, "Fechar"); // ação primária vira Fechar no replay (falha sozinho se ausente)

    // Reenvio após editar o valor conserva a MESMA chave de envio (M-10 morre aqui).
    await change(byInput(m.container, "valor"), "20,00");
    await submit(formOf(m.container));
    assert.equal(calls.length, 2, "formulário segue aberto após o replay e aceita reenvio");
    const first = calls[0] as { client_action_id: string };
    const second = calls[1] as { client_action_id: string };
    assert.equal(second.client_action_id, first.client_action_id, "reenvio conserva o MESMO client_action_id");
    assert.deepEqual(created, [], "replay nunca aciona refresh");

    // (b) CONFLITO: mesma chave com outros dados → 409 `client_action_conflict` traduz a mensagem fechada (M-14 morre aqui).
    await submit(formOf(m.container));
    assert.equal(calls.length, 3);
    assert.match(
      text(m.container),
      /Este envio já foi registrado com outros dados\. Confira o extrato antes de tentar de novo\./,
      "mensagem fechada do client_action_conflict (M-14)",
    );
    assert.equal(uncertainCalls, 0, "409 é recusa confirmada, não incerteza");
    assert.ok(formOf(m.container), "conflito mantém o formulário aberto");

    // (c) REDE: falha sem resposta HTTP = desfecho incerto → a página relê a lista (onUncertain) e o formulário fica aberto.
    await submit(formOf(m.container));
    assert.equal(calls.length, 4);
    assert.equal(uncertainCalls, 1, "falha de rede chama onUncertain uma única vez");
    assert.match(text(m.container), /Sem conexão com o servidor\. Nada foi confirmado; confira e tente de novo\./);
    assert.ok(formOf(m.container), "incerteza mantém o formulário aberto para reenvio");
    assert.deepEqual(created, [], "incerteza não confirma criação");
  } finally {
    await m.unmount();
  }
});

// -----------------------------------------------------------------------------------------------------
// T-28
// -----------------------------------------------------------------------------------------------------

function financeModel(over: Record<string, unknown> = {}) {
  const summary = emptyFinancialSummary();
  return {
    state: { tab: "ext", accountId: "acc-1", target: null },
    onState: () => undefined,
    summary: { ...summary, cash: { ...summary.cash, totalBalance: 7777, accountCount: 1 }, receivable: { ...summary.receivable, openCount: 1, overdueCount: 0 }, payable: { ...summary.payable, openCount: 0, overdueCount: 0 } },
    summaryLoading: false,
    accounts: { items: [ACCOUNTS[0]], loading: false, failed: false, total: 1 },
    balances: { "acc-1": { accountId: "acc-1", openingBalance: 0, inflow: 100, outflow: 40, balance: 60 } },
    receivables: { items: [], loading: false, failed: false, total: 0, hasMore: false, loadingMore: false, loadMore: async () => undefined },
    payables: { items: [], loading: false, failed: false, total: 0, hasMore: false, loadingMore: false, loadMore: async () => undefined },
    entries: { items: [], loading: false, failed: false, total: 0 },
    aggregates: {
      [AGGREGATE_KEYS.pending]: { groupBy: "none", currency: "BRL", timezone: "America/Sao_Paulo", items: [{ bucket: null, count: 1, inflow: 100, outflow: 40, net: 60 }] },
      [AGGREGATE_KEYS.account("acc-1")]: { groupBy: "none", currency: "BRL", timezone: "America/Sao_Paulo", items: [{ bucket: null, count: 1, inflow: 100, outflow: 40, net: 60 }] },
    },
    policy: { canUnreconcile: false, delegatedToFinance: false },
    access: { readEntries: true, readTitles: true, readAccounts: true, pay: true, createEntry: true, reconcile: true, createAccount: true },
    failed: false,
    stale: false,
    lastUpdatedAt: null,
    entryBusyId: null,
    entryMessage: null,
    onRetry: () => undefined,
    onNewAccount: () => undefined,
    onNewEntry: () => undefined,
    onPay: () => undefined,
    onReconcile: () => undefined,
    onUnreconcile: () => undefined,
    ...over,
  };
}

test("T-28 aparências A, B e C exibem/escondem Lançamento avulso pelo gate e chamam onNewEntry", async () => {
  const base = financeModel();
  for (const View of [FinanceiroViewA, FinanceiroViewB, FinanceiroViewC]) {
    const shown = renderToStaticMarkup(React.createElement(View, { ...base }));
    assert.match(shown, /Lançamento avulso/, `${View.name} com createEntry=true exibe a ação`);
    const hidden = renderToStaticMarkup(React.createElement(View, { ...base, access: { ...base.access, createEntry: false } }));
    assert.doesNotMatch(hidden, /Lançamento avulso/, `${View.name} sem createEntry esconde a ação`);
  }

  for (const View of [FinanceiroViewA, FinanceiroViewB, FinanceiroViewC]) {
    let entryClicks = 0;
    let accountClicks = 0;
    const m = await mount(
      React.createElement(View, {
        ...base,
        onNewEntry: () => {
          entryClicks += 1;
        },
        onNewAccount: () => {
          accountClicks += 1;
        },
      }),
    );
    try {
      await click(buttonByText(m.container, "Lançamento avulso"));
      assert.equal(entryClicks, 1, `${View.name} deve chamar onNewEntry`);
      assert.equal(accountClicks, 0, `${View.name} não pode chamar onNewAccount`);
    } finally {
      await m.unmount();
    }
  }
});

// -----------------------------------------------------------------------------------------------------
// T-29
// -----------------------------------------------------------------------------------------------------

test("T-29 lançamento avulso usa Modal paisagem e grade de 2 colunas", () => {
  const html = renderToStaticMarkup(
    React.createElement(LancamentoAvulsoForm, avulsoProps(async () => ({ entry: ENTRY_FIXTURE.data, replayed: false }), () => undefined)),
  );
  assert.match(html, /financeiro-entry-popup/);
  assert.match(html, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(html, /Lançamento avulso/);
  assert.match(html, /Conta/);
  assert.match(html, /Histórico bancário/);
});