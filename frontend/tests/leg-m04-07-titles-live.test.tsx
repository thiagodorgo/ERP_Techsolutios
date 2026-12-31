import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { ACC_BANCO, button, calls, field, json, link, mount, plain, press, refreshAll, refuse, release, row, rows, submit, type, uuid, type Call } from "./helpers/finance-live";

// B-LEG-M04-07 (07b) — Recebidos e Pagos (`/finance?aba=recebidos|pagos`) e o título igual nas três aparências.
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { TitleDetail } = await import("../src/modules/finance/entries/components/TitleDetail");
const { adaptFinancialTitleResponse } = await import("../src/modules/finance/titles/financial-titles.adapter");
const { settlementPeriods } = await import("../src/modules/finance/settlements/settlement-periods");

const E1 = uuid(11);
const settlement = (over: Record<string, unknown> = {}) => ({ entryId: E1, titleId: uuid(1), occurredAt: "2026-12-10T15:00:00.000Z", amountCents: 45000, paymentMethod: "pix", accountId: ACC_BANCO, partyName: "Cliente Alfa", document: "NF 0001", ...over });
const envelope = (items: unknown[], count: number, amountCents: number) => json(200, { items, aggregate: { count, amountCents }, limit: 20, offset: 0 });
/** O servidor soma o filtro inteiro (137 baixas), que é mais do que a página traz. */
const server = (call: Call) => {
  if (call.path !== "/financial-settlements") return null;
  if (call.query.get("limit") === "1") return envelope([], 3, 120050);
  return envelope([settlement(), settlement({ entryId: uuid(12), partyName: "Cliente Beta", amountCents: 9990, abatementCents: 1000, paymentMethod: "cash" })], 137, 9876543);
};
const listCalls = () => calls.filter((call) => call.path === "/financial-settlements" && call.query.get("limit") !== "1");

test("07b A B C exibem os mesmos títulos e totais literais", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=rec", appearance });
    const beta = row(container, uuid(2)) ?? row(container, `t:${uuid(2)}`) ?? rows(container).find((el) => plain(el).includes("Cliente Beta"));
    assert.ok(beta, `aparência ${appearance}: título na lista`);
    await press(beta);
    // Saldo = 500 − 100 − 50 de abatimento; a parcela e o abatimento aparecem.
    assert.match(plain(container), /Saldo em abertoR\$ 350,00/, `aparência ${appearance}: saldo desconta o abatimento`);
    assert.match(plain(container), /AbatimentoR\$ 50,00/);
    assert.match(plain(container), /Parcela02\/05/);
    assert.ok(link(container, "Recebidos") && link(container, "Pagos"), `aparência ${appearance}: atalhos`);
    await unmount();
    const payable = await mount(FinanceiroPage, { url: "/finance?aba=pag", appearance });
    assert.ok(rows(payable.container).some((el) => plain(el).includes("Fornecedor Gama")), `aparência ${appearance}: lado a pagar`);
    await payable.unmount();
  }
});

test("07b Recebidos mostra o total do servidor, não a soma da página, e filtra no servidor", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=recebidos", respond: server });
  assert.match(plain(container), /137 recebimentos neste filtro · total R\$ 98\.765,43/);
  assert.match(plain(row(container, E1)!), /10\/12\/2026.*Cliente Alfa.*NF 0001.*Pix.*R\$ 450,00/);
  assert.equal(listCalls()[0].query.get("view"), "received");

  const month = settlementPeriods()[2];
  const card = button(container, /^Recebido neste mês: R\$ 1\.200,50, 3 recebimentos/);
  await press(card);
  assert.deepEqual([listCalls().at(-1)!.query.get("from"), listCalls().at(-1)!.query.get("to")], [month.from, month.to]);
  assert.equal(button(container, /^Recebido neste mês/)!.getAttribute("aria-pressed"), "true");
  await press(button(container, "Dinheiro"));
  assert.equal(listCalls().at(-1)!.query.get("payment_method"), "cash");
  assert.equal(listCalls().at(-1)!.query.get("from"), month.from, "o segundo filtro soma ao primeiro");
  await press(button(container, /^Limpar o período$/));
  assert.equal(listCalls().at(-1)!.query.get("from"), null);
  await type(field(container, "busca"), " Beta ");
  await submit(container.querySelector("form") as never);
  assert.equal(listCalls().at(-1)!.query.get("search"), "Beta");
  await press(button(container, "Próxima"));
  assert.equal(listCalls().at(-1)!.query.get("offset"), "20");
  await unmount();
});

test("07b Pagos pede o lado a pagar e fala de pagamentos", async () => {
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=pagos", respond: server });
  assert.equal(listCalls()[0].query.get("view"), "paid");
  assert.match(plain(container), /137 pagamentos neste filtro/);
  assert.match(plain(container), /FORNECEDOR/);
  await unmount();
});

test("07b loading vazio erro 403 e stale são estados distintos", async () => {
  const at = (state: string, respond: (call: Call) => Response | Promise<Response> | null | undefined, permissions?: string[]) =>
    mount(FinanceiroPage, { url: "/finance?aba=recebidos", respond: (call) => (call.path === "/financial-settlements" ? respond(call) : null), permissions }).then((view) => ({ ...view, state }));

  const loading = await at("carregando", () => new Promise<Response>(() => undefined));
  assert.ok(loading.container.querySelector("[aria-busy='true']") || plain(loading.container).includes("carregando"));
  assert.doesNotMatch(plain(loading.container), /Nenhum recebimento/);
  await loading.unmount();

  const empty = await at("vazio", () => envelope([], 0, 0));
  assert.match(plain(empty.container), /Nenhum recebimento registrado ainda\./);
  await empty.unmount();

  const failed = await at("erro", () => json(500, { error: { code: "INTERNAL", message: "x" } }));
  assert.match(plain(failed.container), /Não foi possível carregar os recebimentos/);
  assert.match(plain(failed.container), /Indisponível/);
  assert.doesNotMatch(plain(failed.container), /Nenhum recebimento|R\$ 0,00/);
  await failed.unmount();

  const broken = await at("fora do contrato", () => json(200, { items: [], pagination: { total: 0 } }));
  assert.match(plain(broken.container), /Não foi possível carregar os recebimentos/, "resposta sem o total não vira vazio");
  await broken.unmount();

  const denied = await at("403", () => refuse(403, "direction_forbidden"));
  assert.match(plain(denied.container), /Acesso não permitido/);
  await denied.unmount();
  const noPermission = await at("sem permissão", () => envelope([], 0, 0), ["financial_entries:read", "financial_payables:read"]);
  assert.match(plain(noPermission.container), /Acesso não permitido/);
  assert.equal(calls.filter((call) => call.path === "/financial-settlements").length, 0, "sem a leitura do lado, nada é pedido");
  await noPermission.unmount();

  let down = false;
  const stale = await at("desatualizado", (call) => (down ? json(503, { error: { code: "X", message: "x" } }) : server(call)));
  down = true;
  await refreshAll();
  assert.match(plain(stale.container), /Dados desatualizados/);
  assert.ok(row(stale.container, E1), "a lista anterior continua na tela");
  await stale.unmount();
});

test("07b resposta atrasada do filtro anterior não substitui a nova", async () => {
  let answer: (response: Response) => void = () => undefined;
  const { container, unmount } = await mount(FinanceiroPage, {
    url: "/finance?aba=recebidos",
    respond: (call) => {
      if (call.path !== "/financial-settlements" || call.query.get("limit") === "1") return server(call);
      if (call.query.get("payment_method") === "cash") return new Promise<Response>((resolve) => (answer = resolve));
      if (call.query.get("payment_method") === "card") return envelope([settlement({ entryId: uuid(13), partyName: "Só cartão" })], 1, 700);
      return server(call);
    },
  });
  await press(button(container, "Dinheiro"));
  await press(button(container, "Cartão"));
  await release(() => answer(envelope([settlement({ entryId: uuid(14), partyName: "Atrasado" })], 1, 100)));
  assert.match(plain(container), /Só cartão/);
  assert.doesNotMatch(plain(container), /Atrasado/);
  await unmount();
});

test("D-DONO-3012: a diferença do sistema antigo aparece com nome próprio, sem autor e sem estorno; o abatimento comum não muda", async () => {
  const respond = (call: Call) => (call.path === "/financial-settlements"
    ? envelope([settlement({ legacyDifferenceCents: 1000, authorMissing: true }), settlement({ entryId: uuid(12), partyName: "Cliente Beta", abatementCents: 500 })], 2, 90000) : null);
  const { container, unmount } = await mount(FinanceiroPage, { url: "/finance?aba=recebidos", respond });
  await press(row(container, E1)!);
  assert.match(plain(container), /Diferença do sistema antigoR\$ 10,00/);
  assert.match(plain(container), /Autor da baixanão registrado/);
  assert.match(plain(container), /esta baixa não pode ser estornada/);
  assert.doesNotMatch(plain(container), /AbatimentoR\$/);
  assert.equal(Boolean(button(container, "Estornar")), false);
  await press(row(container, uuid(12))!);
  assert.match(plain(container), /AbatimentoR\$ 5,00/);
  assert.doesNotMatch(plain(container), /Diferença do sistema antigo|não registrado/);
  assert.equal(Boolean(button(container, "Estornar")), true);
  await unmount();
});

test("D-DONO-3012: o detalhe do título separa a diferença do abatimento", () => {
  const show = (over: object) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TitleDetail, {
    title: { ...adaptFinancialTitleResponse({ data: { id: uuid(1), direction: "receivable", partyType: "customer", partyName: "Cliente", status: "paid", dueDate: "2026-12-20", amount: 100, paidAmount: 60, openBalanceCents: 0, ...over } })! },
    canPay: true, onPay: () => undefined,
  } as never)));
  const legacy = show({ abatementAmount: 0, legacyDifferenceAmount: 40 });
  assert.match(legacy, /Diferença do sistema antigo/);
  assert.doesNotMatch(legacy, /Abatimento/);
  const common = show({ abatementAmount: 40 });
  assert.match(common, /Abatimento/);
  assert.doesNotMatch(common, /Diferença do sistema antigo/);
});
