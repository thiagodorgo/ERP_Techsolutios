import assert from "node:assert/strict";
import test from "node:test";

import { ACC_BANCO, all, button, calls, details, dialog, field, FINANCE, json, key, link, mount, plain, press, refuse, release, row, rows, submit, title, TITLES, type, uuid, writes, type Call } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// B-LEG-M04-07 (07b) — agir sobre o título e sobre o que já foi recebido ou pago.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { titleOpenBalance } = await import("../src/modules/finance/entries/useFinanceActions");
const { historyChangesText } = await import("../src/modules/finance/titles/TitleHistory");

const E1 = uuid(11);
const E2 = uuid(12);
const item = (entryId: string, partyName: string) => ({ entryId, titleId: uuid(1), occurredAt: "2026-12-10T15:00:00.000Z", amountCents: 45000, abatementCents: 2500, paymentMethod: "pix", accountId: ACC_BANCO, partyName, document: "NF 0001" });
const settlements = (call: Call) => (call.path === "/financial-settlements" ? json(200, { items: [item(E1, "Cliente Alfa"), item(E2, "Cliente Beta")], aggregate: { count: 2, amountCents: 90000 }, limit: 20, offset: 0 }) : null);

test("07b indicador filtra e linha abre um único detalhe pelo teclado", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=recebidos", respond: settlements });
  await press(button(container, /^Recebido hoje/));
  assert.match(plain(container), /Filtro: Hoje/);
  assert.equal(all(row(container, E1)!, "button").length, 0, "a linha não tem botão");
  await key(row(container, E1), "Enter");
  assert.equal(details(container).length, 1);
  await key(row(container, E2), " ");
  assert.equal(details(container).length, 1, "um detalhe por vez");
  assert.equal(row(container, E2)!.getAttribute("aria-expanded"), "true");
  assert.match(plain(details(container)[0]), /Cliente Beta.*R\$ 450,00.*AbatimentoR\$ 25,00.*Banco Um Matriz/);
  assert.equal(link(details(container)[0], "Abrir o título")!.getAttribute("href"), `/finance?aba=rec&filtro=titulo:${uuid(1)}`);
  await key(row(container, E2), "Escape");
  assert.equal(details(container).length, 0);
  await unmount();
});

test("07b botão de dinheiro segue a permissão da ação", async () => {
  const semEstorno = FINANCE.filter((permission) => permission !== "financial_entries:reverse");
  const consulta = await mount(FinanceiroPage, { url: "/finance?aba=recebidos", respond: settlements, permissions: semEstorno });
  await press(row(consulta.container, E1));
  assert.equal(button(consulta.container, "Estornar"), undefined);
  await consulta.unmount();

  const semBaixa = await mount(FinanceiroPage, { url: "/finance?aba=rec", permissions: FINANCE.filter((permission) => permission !== "financial_entries:create") });
  await press(rows(semBaixa.container)[0]);
  assert.equal(button(semBaixa.container, "Registrar recebimento"), undefined);
  await semBaixa.unmount();

  const soReceber = await mount(FinanceiroPage, { url: "/finance?aba=rec", permissions: ["financial_entries:read", "financial_receivables:read", "financial_accounts:read"] });
  assert.ok(link(soReceber.container, "Recebidos"));
  assert.equal(link(soReceber.container, "Pagos"), undefined, "sem a leitura do lado a pagar, não há atalho");
  await soReceber.unmount();
});

test("07b estorno pede confirmação, envia uma vez e, na conta desativada, só vai com o motivo", async () => {
  let answer: (response: Response) => void = () => undefined;
  let attempt = 0;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=recebidos",
    respond: (call) => {
      if (call.method !== "POST") return settlements(call);
      attempt += 1;
      return attempt === 1 ? new Promise<Response>((resolve) => (answer = resolve)) : json(201, { data: { id: uuid(99), accountId: ACC_BANCO, titleId: uuid(1), direction: "out", amount: 450, currency: "BRL", paymentMethod: "pix", occurredAt: "2026-12-11T12:00:00.000Z", competencia: "2026-12", reversalOf: E1, reconciled: false, active: true, createdAt: "2026-12-11T12:00:00.000Z", updatedAt: "2026-12-11T12:00:00.000Z" } });
    },
  });
  await press(row(container, E1));
  await press(button(container, "Estornar"));
  assert.equal(writes().length, 0, "o primeiro clique só pergunta");
  await press(button(container, "Confirmar estorno"));
  assert.equal(button(container, "Estornando…")!.hasAttribute("disabled"), true);
  assert.deepEqual(writes().map((call) => [call.path, call.body]), [[`/financial-entries/${E1}/reverse`, null]]);
  await release(() => answer(refuse(422, "undo_reason_required")));
  await type(field(container, "motivo"), "  Pagamento lançado no cliente errado ");
  await press(button(container, "Confirmar estorno"));
  assert.deepEqual(writes()[1].body, { reason: "Pagamento lançado no cliente errado" });
  assert.match(plain(container), /Recebimento estornado\. O título voltou a ter saldo em aberto\./);
  await unmount();
});

test("07b abatimento só vai quando quita o título e com motivo; o corpo leva os dois campos", async () => {
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=rec",
    respond: (call) => (call.method === "POST" ? json(200, { data: title({ paidAmount: 900, abatementAmount: 100, status: "paid" }) }) : null),
  });
  await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
  await press(button(container, "Registrar recebimento"));
  const form = () => all(dialog(container)!, "form")[0];
  await type(field(form(), "conta"), ACC_BANCO);
  await type(field(form(), "historico"), uuid(801));
  await type(field(form(), "abatimento"), "100,00");
  await submit(form());
  assert.match(plain(form()), /Escreva o motivo do abatimento\./);
  await type(field(form(), "motivo-abatimento"), "Desconto combinado");
  await type(field(form(), "valor"), "500,00");
  await submit(form());
  assert.match(plain(form()), /precisa fechar o saldo em aberto/);
  assert.equal(writes().length, 0);
  assert.equal(writes().length, 0);
  await press(button(form(), "Usar R$ 900,00"));
  await submit(form());
  assert.equal(writes().length, 1);
  assert.deepEqual([writes()[0].body.amount, writes()[0].body.abatement_amount, writes()[0].body.abatement_reason], [900, 100, "Desconto combinado"]);
  await unmount();
});

test("07b editar relê o título e manda só o que mudou: a descrição gravada não é apagada", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec", respond: (call) => (call.method === "PATCH" ? json(200, { data: title({ document: "NF 9" }) }) : null) });
  await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
  await press(button(container, "Editar"));
  await type(field(container, "document"), "NF 9");
  await submit(all(container, "form").find((el) => el.getAttribute("aria-label") === "Editar título a receber"));
  assert.deepEqual(writes().map((call) => call.body), [{ document: "NF 9" }]);
  await unmount();
});

test("07b emissão e histórico vêm do servidor quando a pessoa pede, sem expor identificador", async () => {
  const history = [
    { id: uuid(51), kind: "updated", occurredAt: "2026-12-02T15:30:00.000Z", changes: { amount: { from: 900, to: 1000 }, accountId: { from: uuid(5), to: uuid(6) }, partyName: { changed: true } }, actor: { userId: uuid(7), name: "Ana Financeiro" } },
    { id: uuid(52), kind: "launched", occurredAt: "2026-12-01T12:00:00.000Z", changes: {}, actor: { userId: null, name: null } },
  ];
  let fail = true;
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec", respond: (call) => (call.path.endsWith("/history") ? (fail ? json(500, {}) : json(200, { items: history })) : null) });
  await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
  assert.equal(calls.some((call) => call.path.endsWith("/history")), false);
  await press(button(container, "Emissão e histórico"));
  assert.match(plain(container), /Não foi possível carregar o histórico/);
  fail = false;
  await press(button(container, "Tentar novamente"));
  assert.match(plain(container), /Emissão05\/11\/2026/);
  assert.match(plain(container), /Alterado · valor: R\$ 900,00 → R\$ 1\.000,00; conta; nome da pessoa/);
  assert.match(plain(container), /Ana Financeiro/);
  assert.doesNotMatch(plain(container), new RegExp(uuid(5)));
  await unmount();
  assert.equal(historyChangesText({ kind: "updated", changes: { segredo: { from: "a", to: "b" } } }), "", "campo desconhecido não aparece");
});

test("07b saldo em aberto é o que o servidor mandou, nunca conta da tela", async () => {
  assert.equal(titleOpenBalance({ openBalance: 350 }), 350);
  assert.equal(titleOpenBalance({}), null);
  for (const [openBalanceCents, shown] of [[12345, /Saldo em abertoR\$ 123,45/], [null, /Saldo em abertoIndisponível/]] as const) {
    const one = title({ openBalanceCents });
    const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec", respond: (call) => (call.path === "/financial-titles" ? json(200, { items: [one], pagination: { limit: 100, offset: 0, total: 1 } }) : null) });
    await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
    assert.match(plain(details(container)[0]), shown);
    await press(button(container, "Registrar recebimento"));
    assert.equal((propsOf(field(dialog(container)!, "valor")!) as { value?: string }).value, openBalanceCents === null ? "" : "123,45");
    await unmount();
  }
  assert.equal(TITLES.length, 3);
});

test("07b abatimento não troca o valor que a pessoa digitou: avisa e só troca no clique", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec" });
  await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
  await press(button(container, "Registrar recebimento"));
  const form = () => all(dialog(container)!, "form")[0];
  const amount = () => (propsOf(field(form(), "valor")!) as { value?: string }).value;
  await type(field(form(), "abatimento"), "50,00");
  assert.equal(amount(), "950,00", "sem valor digitado, a sugestão acompanha");
  assert.match(plain(form()), /Ajustado: o saldo em aberto menos o abatimento\./);
  await type(field(form(), "valor"), "600,00");
  await type(field(form(), "abatimento"), "100,00");
  assert.equal(amount(), "600,00");
  assert.match(plain(form()), /O valor digitado foi mantido\. Com o abatimento, para quitar o título faltam R\$ 900,00\./);
  await press(button(form(), "Usar R$ 900,00"));
  assert.equal(amount(), "900,00");
  assert.doesNotMatch(plain(form()), /O valor digitado foi mantido/);
  await unmount();
});

test("07b resposta atrasada da primeira edição não troca o segundo formulário nem apaga o digitado", async () => {
  let answer: (response: Response) => void = () => undefined;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=rec",
    respond: (call) => (call.path === `/financial-titles/${uuid(1)}` ? new Promise<Response>((resolve) => (answer = resolve)) : null),
  });
  const edit = async (name: string) => {
    await press(rows(container).find((el) => plain(el).includes(name)));
    await press(button(container, "Editar"));
  };
  await edit("Cliente Alfa");
  await edit("Cliente Beta");
  await type(field(container, "document"), "RASCUNHO");
  await release(() => answer(json(200, { data: title() })));
  const draft = field(container, "document");
  assert.ok(draft, "o formulário continua aberto");
  assert.equal((propsOf(draft) as { value?: string }).value, "RASCUNHO");
  await unmount();
});

test("07b estornar a única linha da última página volta para a última que existe", async () => {
  let left = 21;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=recebidos",
    respond: (call) => {
      if (call.method === "POST") {
        left = 20;
        return json(201, { data: { id: uuid(99), accountId: ACC_BANCO, titleId: uuid(1), direction: "out", amount: 450, currency: "BRL", paymentMethod: "pix", occurredAt: "2026-12-11T12:00:00.000Z", competencia: "2026-12", reversalOf: uuid(120), reconciled: false, active: true, createdAt: "2026-12-11T12:00:00.000Z", updatedAt: "2026-12-11T12:00:00.000Z" } });
      }
      if (call.path !== "/financial-settlements") return null;
      const offset = Number(call.query.get("offset"));
      const items = Array.from({ length: left }, (_, index) => item(uuid(100 + index), `Cliente ${index + 1}`)).slice(offset, offset + Number(call.query.get("limit")));
      return json(200, { items, aggregate: { count: left, amountCents: left * 45000 }, limit: 20, offset });
    },
  });
  await press(all(container, "button").find((el) => /próxima/i.test(`${el.getAttribute("aria-label")}${plain(el)}`)));
  assert.match(plain(container), /21–21 de 21/);
  await press(row(container, uuid(120)));
  await press(button(container, "Estornar"));
  await press(button(container, "Confirmar estorno"));
  assert.match(plain(container), /1–20 de 20/);
  assert.match(plain(container), /20 recebimentos neste filtro · total R\$ 9\.000,00/);
  assert.doesNotMatch(plain(container), /Nenhum recebimento/);
  await unmount();
});

test("07b pago mais abatimento acima do nominal: o servidor manda a conta crua e a tela mostra zero, nunca negativo", async () => {
  // Regra atual: valor − pago − abatimento é do servidor (aqui, 1.000 − 1.000 − 50 = −5000 centavos); o piso zero é da leitura na tela.
  const one = title({ status: "partially_paid", amount: 1000, paidAmount: 1000, abatementAmount: 50, openBalanceCents: -5000 });
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec", respond: (call) => (call.path === "/financial-titles" ? json(200, { items: [one], pagination: { limit: 100, offset: 0, total: 1 } }) : null) });
  await press(rows(container).find((el) => plain(el).includes("Cliente Alfa")));
  assert.match(plain(details(container)[0]), /Saldo em abertoR\$ 0,00/);
  assert.doesNotMatch(plain(details(container)[0]), /-\s?R\$|R\$\s?-/);
  await unmount();
});
