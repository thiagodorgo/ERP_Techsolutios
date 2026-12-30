import assert from "node:assert/strict";
import test from "node:test";

import { ACC_BANCO, ACC_CAIXA, ACCOUNTS, all, button, calls, details, dialog, dom, field, FINANCE, json, key, link, mount, plain, press, refreshAll, refuse, release, row, submit, SUMMARY, TENANT_ID, type, uuid, writes, type Call } from "./helpers/finance-live";

// B-LEG-M04-07 (07d) — Contas (`?aba=contas`) e extrato da conta (`?aba=extrato`), e o que as três aparências já tinham.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const React = await import("react");
const { RecordBoundary } = await import("../src/components/shell/RecordBoundary");
const { getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { useTenantContext } = await import("../src/providers/TenantProvider");
const { settlementPeriods } = await import("../src/modules/finance/settlements/settlement-periods");

const entry = (n: number, over: Record<string, unknown> = {}) => ({ id: uuid(n), accountId: ACC_BANCO, titleId: null, direction: "in", amount: 100, currency: "BRL", paymentMethod: "pix", category: null, financialCategoryId: null, occurredAt: "2026-12-05T15:00:00.000Z", competencia: "2026-12", description: null, reversalOf: null, reconciled: false, divergenceType: null, reconciliationRef: null, reconciledAt: null, reconciledBy: null, active: true, createdAt: "2026-12-05T15:00:00.000Z", updatedAt: "2026-12-05T15:00:00.000Z", ...over });
const ROWS = [
  { entry: entry(21, { titleId: uuid(1) }), saldoCorrenteCents: 510000 },
  { entry: entry(22, { direction: "out", amount: 40.5, description: "Tarifa do banco", reconciled: true, paymentMethod: "card" }), saldoCorrenteCents: 505950 },
];
const statement = (items: unknown[], total: number, over: Record<string, unknown> = {}) =>
  json(200, { data: { consolidated: true, account: { id: ACC_BANCO, name: "Banco Um Matriz", currency: "BRL", isActive: true, openingBalance: 5000 }, openingBalanceCents: 500000, items, totals: { inflowCents: 1234567, outflowCents: 405000, netCents: 829567, count: total }, closingBalanceCents: 505950, accountBalanceCents: 777701, limit: 20, offset: 0, total, ...over } });
const server = (call: Call) => {
  if (call.path !== `/financial-accounts/${ACC_BANCO}/statement`) return null;
  if (call.query.get("reconciled") === "false" && call.query.get("limit") === "1") return statement([], 7);
  return statement(ROWS, 42);
};
const reads = () => calls.filter((call) => call.path.endsWith("/statement") && call.query.get("limit") !== "1");
const extrato = `/finance?aba=extrato&conta=${ACC_BANCO}`;

test("07d A B C preservam contas extrato conciliação e fechamento", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const ext = await mount(FinanceiroPage, {
      url: `/finance?aba=ext&conta=${ACC_BANCO}`,
      appearance,
      respond: (call) => (call.path === "/financial-entries" ? json(200, { items: [entry(21, { description: "Depósito do cliente" })], pagination: { limit: 100, offset: 0, total: 1 } }) : null),
    });
    assert.match(plain(ext.container), /Depósito do cliente/, `aparência ${appearance}: extrato`);
    assert.ok(link(ext.container, "Contas"), `aparência ${appearance}: atalho das contas`);
    await ext.unmount();

    // Conciliar: dois envios no mesmo instante viram UM pedido.
    let answer: (response: Response) => void = () => undefined;
    const conc = await mount(FinanceiroPage, {
      url: "/finance?aba=conc&filtro=conc:pendente",
      appearance,
      respond: (call) => {
        if (call.path === "/financial-entries") return json(200, { items: [entry(21)], pagination: { limit: 100, offset: 0, total: 1 } });
        if (call.path === `/financial-entries/${uuid(21)}/reconcile`) return new Promise<Response>((resolve) => (answer = resolve));
        return null;
      },
    });
    const pending = all(conc.container, "tr").find((el) => (el.getAttribute("data-row-key") ?? "").includes(uuid(21)));
    await press(pending);
    const open = button(conc.container, "Conciliar");
    if (open) await press(open);
    const form = all(dom.doc.body, "form").find((el) => all(el, "button").some((item) => /Conciliar|Confirmar|Conferir|Bate/.test(plain(item))));
    assert.ok(form, `aparência ${appearance}: formulário de conciliação`);
    await submit(form);
    await submit(form);
    assert.equal(writes().length, 1, `aparência ${appearance}: um envio só`);
    await release(() => answer(json(200, { data: entry(21, { reconciled: true, reconciledAt: "2026-12-06T12:00:00.000Z" }) })));
    await conc.unmount();
  }
});

test("07d extrato mostra o saldo depois de cada linha e os totais do servidor", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: extrato, respond: server });
  const month = settlementPeriods()[2];
  assert.deepEqual([reads()[0].query.get("from"), reads()[0].query.get("to")], [month.from, month.to], "abre no mês corrente");
  assert.match(plain(container), /Extrato: Banco Um Matriz/);
  assert.match(plain(row(container, uuid(21))!), /05\/12\/2026.*Baixa de título.*Pix.*\+ R\$ 100,00.*R\$ 5\.100,00/);
  assert.match(plain(row(container, uuid(22))!), /Tarifa do banco.*Cartão.*Conciliado.*− R\$ 40,50.*R\$ 5\.059,50/);
  assert.ok(button(container, /^Saldo atual da conta: R\$ 7\.777,01/));
  assert.ok(button(container, /^Saídas no período: R\$ 4\.050,00/));

  await press(button(container, /^Entradas no período: R\$ 12\.345,67/));
  assert.equal(reads().at(-1)!.query.get("direction"), "in");
  assert.ok(button(container, /^Saídas no período: R\$ 4\.050,00/), "o indicador do período não muda com o filtro da lista");
  await press(button(container, /^A conciliar no período: 7/));
  assert.equal(reads().at(-1)!.query.get("reconciled"), "false");
  await press(button(container, "Cartão"));
  assert.equal(reads().at(-1)!.query.get("payment_method"), "card");
  await press(button(container, /^Limpar o período$/));
  assert.equal(reads().at(-1)!.query.get("from"), null);

  await key(row(container, uuid(21)), "Enter");
  assert.equal(details(container).length, 1);
  assert.equal(link(container, "Abrir o título")!.getAttribute("href"), `/finance?aba=rec&filtro=titulo:${uuid(1)}`);
  assert.match(link(container, "Conciliar ou estornar no Financeiro")!.getAttribute("href")!, new RegExp(`conta=${ACC_BANCO}.*dia.*2026-12-05.*lancamento=${uuid(21)}`));
  await unmount();
});

test("07d quem vê só parte da conta recebe as linhas sem saldo, nunca R$ 0,00", async () => {
  const partial = { consolidated: false, totals: null, openingBalanceCents: null, closingBalanceCents: null, accountBalanceCents: null };
  const { container, unmount } = await mount(FinanceiroPage, {
    url: extrato,
    respond: (call) => (call.path.endsWith("/statement") ? statement([{ entry: entry(21), saldoCorrenteCents: null }], 1, partial) : null),
  });
  assert.match(plain(container), /pátios fora do seu acesso/);
  assert.match(plain(row(container, uuid(21))!), /—$/);
  assert.doesNotMatch(plain(container), /R\$ 0,00/);
  await unmount();
});

test("07d imprimir lê o recorte inteiro em uma resposta e recusa recorte incompleto ou acima do teto", async () => {
  let printed = 0;
  Object.assign(dom.doc.body, { classList: { add: () => undefined, remove: () => undefined } });
  Object.assign(window, { print: () => (printed += 1), requestAnimationFrame: (run: () => void) => (run(), 1), cancelAnimationFrame: () => undefined });
  let total = 3;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: extrato,
    respond: (call) => {
      if (!call.path.endsWith("/statement") || call.query.get("print") !== "true") return server(call);
      assert.equal(call.query.get("limit"), null);
      assert.equal(call.query.get("offset"), null);
      if (total > 2_000) return refuse(422, "statement_print_limit");
      return statement([...ROWS, { entry: entry(23, { description: "Terceira linha" }), saldoCorrenteCents: 515950 }], total);
    },
  });
  try {
    await press(button(container, "Imprimir"));
    const sheet = all(dom.doc.body, "section").find((el) => el.getAttribute("aria-label") === "Extrato da conta" && plain(el).includes("Saldo atual da conta:"));
    assert.ok(sheet);
    assert.match(plain(sheet), /Extrato da conta: Banco Um Matriz.*Este mês.*Baixa de título.*Tarifa do banco.*Terceira linha.*R\$ 5\.159,50.*Entradas: R\$ 12\.345,67/);
    assert.equal(printed, 1);
    total = 4;
    await press(button(container, "Imprimir"));
    assert.match(plain(container), /A conta mudou enquanto o extrato era lido, e nada foi impresso\. Imprima de novo\./);
    assert.equal(printed, 1);
    total = 2_001;
    await press(button(container, "Imprimir"));
    assert.match(plain(container), /Mais de 2\.000 lançamentos: refine os filtros para imprimir o extrato/);
    assert.equal(printed, 1);
  } finally {
    await unmount();
  }
});

test("07d extrato: carregando, vazio, erro, sem acesso e conta não escolhida são estados distintos", async () => {
  const at = (respond: (call: Call) => Response | Promise<Response> | null, url = extrato, permissions?: string[]) =>
    mount(FinanceiroPage, { url, permissions, respond: (call) => (call.path.endsWith("/statement") ? respond(call) : null) });
  const loading = await at(() => new Promise<Response>(() => undefined));
  assert.ok(loading.container.querySelector("[aria-busy='true']") || /…/.test(plain(loading.container)));
  await loading.unmount();
  const empty = await at(() => statement([], 0));
  assert.match(plain(empty.container), /Nenhum lançamento para este filtro/);
  await empty.unmount();
  const failed = await at(() => refuse(500, "internal"));
  assert.match(plain(failed.container), /Não foi possível carregar o extrato/);
  assert.doesNotMatch(plain(failed.container), /Nenhum lançamento/);
  await failed.unmount();
  const denied = await at(() => refuse(403, "forbidden"));
  assert.match(plain(denied.container), /Acesso não permitido/);
  await denied.unmount();
  const none = await at(() => statement([], 0), "/finance?aba=extrato");
  assert.match(plain(none.container), /Escolha a conta para ver o extrato/);
  assert.equal(calls.some((call) => call.path.endsWith("/statement")), false);
  await none.unmount();
});

const accountsServer = (call: Call) => {
  if (call.method !== "GET") return null;
  if (call.path !== "/financial-accounts" || call.query.get("limit") === "100") return null;
  const kind = call.query.get("kind");
  const items = ACCOUNTS.filter((item) => !kind || item.kind === kind).map(({ agency: _agency, accountNumber: _number, ...item }) => item);
  return json(200, { items, pagination: { limit: 20, offset: 0, total: items.length } });
};

test("07d contas: saldo por conta, tipo que filtra, e quem só lê não edita nem desativa", async () => {
  const respond = (call: Call) => (call.path === `/financial-accounts/${ACC_CAIXA}/balance` ? json(200, { data: { accountId: ACC_CAIXA, currency: "BRL", openingBalance: 10, in: 90, out: 30, balance: 70 } }) : accountsServer(call));
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=contas", respond });
  assert.match(plain(row(container, ACC_CAIXA)!), /Caixa da sede.*Caixa.*Ativa.*R\$ 70,00/);
  await press(button(container, /^Caixas: 1/));
  assert.equal(row(container, ACC_BANCO), undefined);
  await key(row(container, ACC_CAIXA), "Enter");
  assert.match(plain(details(container)[0]), /Saldo inicialR\$ 10,00EntradasR\$ 90,00SaídasR\$ 30,00SaldoR\$ 70,00/);
  assert.equal(link(container, "Ver extrato")!.getAttribute("href"), `/finance?aba=extrato&conta=${ACC_CAIXA}`);
  await unmount();

  const reader = await mount(FinanceiroPage, { url: "/finance?aba=contas", respond, permissions: FINANCE.filter((item) => !/financial_accounts:(create|update)/.test(item)) });
  await press(row(reader.container, ACC_BANCO));
  assert.match(plain(details(reader.container)[0]), /Agência0001Número12345-6/);
  assert.deepEqual([button(reader.container, "Editar"), button(reader.container, "Desativar"), button(reader.container, "Nova conta")], [undefined, undefined, undefined]);
  await reader.unmount();
});

test("07d editar conta manda só o que mudou; o saldo inicial travado aparece no campo", async () => {
  let refuseOpening = true;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=contas",
    respond: (call) => {
      if (call.method === "PATCH") return refuseOpening ? refuse(422, "account_has_movements") : json(200, { data: { ...ACCOUNTS[0], name: "Banco Um Filial" } });
      return accountsServer(call);
    },
  });
  await press(row(container, ACC_BANCO));
  await press(button(container, "Editar"));
  const form = () => all(dialog(container)!, "form")[0];
  await submit(form());
  assert.match(plain(form()), /Nada mudou nesta conta/);
  assert.equal(writes().length, 0);
  await type(field(form(), "saldo_inicial"), "50,00");
  await submit(form());
  assert.deepEqual(writes()[0].body, { opening_balance: 50 });
  assert.match(plain(form()), /já tem lançamentos: o saldo inicial não muda mais/);
  refuseOpening = false;
  await type(field(form(), "saldo_inicial"), "0,00");
  await type(field(form(), "nome"), "Banco Um Filial");
  await submit(form());
  assert.deepEqual([writes()[1].path, writes()[1].body], [`/financial-accounts/${ACC_BANCO}`, { name: "Banco Um Filial" }]);
  assert.match(plain(container), /Conta Banco Um Filial atualizada\./);
  await unmount();
});

test("07d desativar pede confirmação e envia uma vez só", async () => {
  let answer: (response: Response) => void = () => undefined;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=contas",
    respond: (call) => (call.method === "DELETE" ? new Promise<Response>((resolve) => (answer = resolve)) : accountsServer(call)),
  });
  await press(row(container, ACC_CAIXA));
  await press(button(container, "Desativar"));
  assert.equal(writes().length, 0);
  await press(button(container, "Confirmar desativação"));
  assert.equal(button(container, "Desativando…")!.hasAttribute("disabled"), true);
  assert.deepEqual(writes().map((call) => [call.method, call.path]), [["DELETE", `/financial-accounts/${ACC_CAIXA}`]]);
  await release(() => answer(json(200, { data: { ...ACCOUNTS[1], isActive: false } })));
  assert.match(plain(container), /Conta Caixa da sede desativada/);
  await unmount();
});

test("07d saldo parcial diz o recorte e, sem nenhuma conta inteira, diz sem acesso em vez de R$ 0,00", async () => {
  const partial = (totalBalance: number, accountCount: number) => (call: Call) => (call.path === "/financial-summary" ? json(200, { data: { ...SUMMARY, cash: { totalBalance, accountCount, currency: "BRL", consolidated: false } } }) : null);
  for (const [url, appearance, card] of [["/finance?aba=contas", "A", /^Saldo das contas do seu acesso/], ["/finance", "A", /^Saldo em caixa/], ["/finance", "B", /^Saldo em caixa/]] as const) {
    const text = (root: Parameters<typeof plain>[0]) => (card ? (button(root, card)?.getAttribute("aria-label") ?? "").replace(/\u00a0/g, " ") : plain(all(root, "aside")[0]));
    const some = await mount(FinanceiroPage, { url, appearance, respond: partial(70, 1) });
    assert.match(text(some.container), /R\$ 70,00.*só 1 conta ativa do seu acesso/, `${url} ${appearance}`);
    assert.doesNotMatch(plain(some.container), /Saldo de todas as contas/);
    await some.unmount();
    const none = await mount(FinanceiroPage, { url, appearance, respond: partial(0, 0) });
    assert.match(text(none.container), /Sem acesso.*contas divididas com pátios fora do seu acesso/, `${url} ${appearance}`);
    assert.doesNotMatch(card ? text(none.container) : text(none.container).slice(0, 90), /R\$ 0,00/);
    await none.unmount();
  }
});

test("07d contas e extrato: a lista que encolheu volta para a última página que existe", async () => {
  for (const url of ["/finance?aba=contas", extrato]) {
    let left = 21;
    const { container, unmount } = await mount(FinanceiroPage, {
      url,
      respond: (call) => {
        const offset = Number(call.query.get("offset"));
        if (call.query.get("limit") !== "20") return server(call);
        const page = Array.from({ length: left }, (_, index) => index).slice(offset, offset + 20);
        if (call.path === "/financial-accounts") return json(200, { items: page.map((n) => ({ ...ACCOUNTS[1], id: uuid(300 + n), name: `Caixa ${n + 1}` })), pagination: { limit: 20, offset, total: left } });
        return call.path.endsWith("/statement") ? statement(page.map((n) => ({ entry: entry(300 + n), saldoCorrenteCents: 100 })), left) : null;
      },
    });
    await press(all(container, "button").find((el) => /próxima/i.test(`${el.getAttribute("aria-label")}${plain(el)}`)));
    assert.match(plain(container), /21–21 de 21/, url);
    left = 20;
    await refreshAll();
    assert.match(plain(container), /1–20 de 20/, url);
    await unmount();
  }
});

test("07b/07d trocar de organização apaga as contas da anterior, mesmo com a resposta dela atrasada", async () => {
  let change: (tenantId: string) => void = () => undefined;
  function Shell() {
    const { activeContext, setActiveContext } = useTenantContext();
    // Como no produto: a troca grava a sessão da nova organização e o contexto juntos.
    change = (tenantId) => {
      const session = getStoredAuthSession()!;
      setStoredAuthSession({ ...session, tenant: { ...session.tenant!, id: tenantId } });
      setActiveContext({ ...activeContext!, tenantId });
    };
    return React.createElement(RecordBoundary, null, React.createElement(FinanceiroPage));
  }
  const list = (name: string) => json(200, { items: [{ ...ACCOUNTS[0], name }], pagination: { limit: 100, offset: 0, total: 1 } });
  for (const url of ["/finance?aba=recebidos", "/finance?aba=extrato"]) {
    for (const late of [false, true]) {
      let org = TENANT_ID;
      const held: Record<string, (response: Response) => void> = {};
      const { container, unmount } = await mount(Shell, {
        url,
        respond: (call) => {
          if (call.path !== "/financial-accounts" || call.query.get("limit") !== "100") return null;
          const mine = org;
          return !late && mine === TENANT_ID ? list("Conta da primeira") : new Promise<Response>((resolve) => (held[mine] = resolve));
        },
      });
      if (!late) assert.match(plain(container), /Conta da primeira/, url);
      org = "org-segunda";
      await release(() => change(org));
      assert.doesNotMatch(plain(container), /Conta da primeira/, `${url}: antes de a segunda responder`);
      await release(() => held[org](list("Conta da segunda")));
      if (late) await release(() => held[TENANT_ID](list("Conta da primeira")));
      assert.match(plain(container), /Conta da segunda/, url);
      assert.doesNotMatch(plain(container), /Conta da primeira/, `${url}: resposta atrasada`);
      await unmount();
    }
  }
});

test("T-07A-ATALHOS-EXTRATO: cada destino exige as permissões efetivas", async () => {
  const cases = [
    { omit: ["screen:finance.accounts"], contas: false, operacao: true, titulo: true },
    { omit: ["financial_accounts:read"], contas: false, operacao: false, titulo: true },
    { omit: ["screen:finance.reconciliation", "financial_entries:reverse"], contas: true, operacao: false, titulo: true },
    { omit: ["financial_titles:read"], contas: true, operacao: true, titulo: false },
    { omit: ["screen:finance.receivables"], contas: true, operacao: true, titulo: false },
    { omit: [], contas: true, operacao: true, titulo: true },
  ];
  for (const caso of cases) {
    const { container, unmount } = await mount(FinanceiroPage, {
      url: extrato,
      respond: server,
      backendRoles: ["legacy_finance"],
      permissions: [...FINANCE, "screen:finance.receivables"].filter((permission) => !caso.omit.includes(permission)),
    });
    try {
      await key(row(container, uuid(21)), "Enter");
      assert.equal(Boolean(link(container, "Ver contas")), caso.contas, caso.omit.join(", "));
      assert.equal(Boolean(link(container, "Conciliar ou estornar no Financeiro")), caso.operacao, caso.omit.join(", "));
      assert.equal(Boolean(link(container, "Abrir o título")), caso.titulo, caso.omit.join(", "));
    } finally {
      await unmount();
    }
  }
});
