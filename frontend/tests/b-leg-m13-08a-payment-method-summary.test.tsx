import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { adaptFinancialSummaryResponse } from "../src/modules/finance/dashboard/financial-summary.adapter";
import { emptyFinancialSummary, SETTLED_PAYMENT_METHOD_OTHER, type PaymentMethodSettlement } from "../src/modules/finance/dashboard/financial-summary.types";
import { entriesListPath } from "../src/modules/finance/entries/financial-entries.service";
import type { EntriesAggregate, FinancialEntry } from "../src/modules/finance/entries/financial-entries.types";
import type { FinancialTitle } from "../src/modules/finance/titles/financial-titles.types";
import { entriesFiltersFor, isFinanceTarget, sixMonthCompetencias, targetLabel, type FinanceState } from "../src/modules/finance/pages/financeiro.state";
import { paymentMethodLabel } from "../src/modules/finance/entries/useFinanceActions";
import type { FinanceiroViewModel } from "../src/modules/finance/pages/views/FinanceiroViewA";
import { AGGREGATE_KEYS, FinanceiroViewA } from "../src/modules/finance/pages/views/FinanceiroViewA";
import { PaymentMethodSettlementBlocks } from "../src/modules/finance/pages/views/financeiro.shared";

// B-LEG-M13-08 fatia 08a (T-08A-03 + errata E4-A) — nas TRÊS aparências, os blocos de MEIO DE PAGAMENTO são clicáveis
// (D-PADRAO-BLOCOS-CLICAVEIS) e filtram a LISTA do extrato NO SERVIDOR (R-1850.1): o clique seta o alvo `meio:<token>`,
// `entriesFiltersFor` produz `paymentMethod` e a requisição da lista carrega `payment_method`. O bloco é um <button>
// (teclado Enter/Espaço nativo, foco visível). E4-A (fail-closed): `settledByPaymentMethod` é OPCIONAL no adapter —
// ausente/ inválido degrada SÓ o bloco de meio ("indisponível"), o resto do resumo renderiza normalmente.
//
// Vermelho-controle na base: as views não renderizam os blocos; `isFinanceTarget("meio:pix")` = false; `targetLabel`
// devolve o token cru; `entriesFiltersFor({target:"meio:pix"})` = {} (sem paymentMethod); o adapter não lê o campo.

const ACCOUNT = { id: "acc-1", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 100, bankName: "BB", active: true, createdAt: "" } as const;
const TITLE: FinancialTitle = { id: "tit-1", direction: "receivable", partyType: "customer", partyName: "Cliente Alfa", document: "NF-12", category: null, description: "Guincho", amount: 500, currency: "BRL", issueDate: null, dueDate: "2026-10-20", paidAmount: 0, openBalance: 500, status: "open", competencia: "2026-10", accountId: null, overdue: true, active: true, createdAt: "" };
void TITLE;
const ENTRY: FinancialEntry = { id: "ent-1", accountId: "acc-1", titleId: null, direction: "in", amount: 300, currency: "BRL", paymentMethod: "pix", category: null, occurredAt: "2026-10-20T12:00:00Z", competencia: "2026-10", description: "Baixa", reversalOf: null, reconciled: false, divergenceType: null, reconciliationRef: null, reconciledAt: null, reconciledBy: null, active: true, createdAt: "", updatedAt: "" };
const CURRENT_MONTH = sixMonthCompetencias()[5];

const SETTLED: PaymentMethodSettlement[] = [
  { paymentMethod: "cash", inflow: 1000, outflow: 0, net: 1000, entryCount: 1 },
  { paymentMethod: "pix", inflow: 300, outflow: 50, net: 250, entryCount: 3 },
  { paymentMethod: "boleto", inflow: 0, outflow: 0, net: 0, entryCount: 0 },
  { paymentMethod: "card", inflow: 0, outflow: 0, net: 0, entryCount: 0 },
  { paymentMethod: "transfer", inflow: 0, outflow: 0, net: 0, entryCount: 0 },
  { paymentMethod: "check", inflow: 0, outflow: 0, net: 0, entryCount: 0 },
];

const aggregate = (count: number, groupBy: "none" | "month" = "none"): EntriesAggregate => ({
  groupBy,
  currency: "BRL",
  timezone: "America/Sao_Paulo",
  items: groupBy === "month" ? [{ bucket: CURRENT_MONTH, count, inflow: 500, outflow: 200, net: 300 }] : [{ bucket: null, count, inflow: 500, outflow: 200, net: 300 }],
});

// Sentinela do campo AUSENTE: em JS, `model({}, undefined)` dispara o default do parâmetro (SETTLED), então não há como
// passar `undefined` direto. Para testar a degradação (settledByPaymentMethod ausente), passa-se SETTLED_ABSENT, que o
// helper mapeia para `undefined`.
const SETTLED_ABSENT = Symbol("settled-absent");
function model(over: Partial<FinanceiroViewModel> = {}, settled: PaymentMethodSettlement[] | typeof SETTLED_ABSENT = SETTLED, state?: Partial<FinanceState>): FinanceiroViewModel {
  const resolvedSettled = settled === SETTLED_ABSENT ? undefined : settled;
  const base = emptyFinancialSummary();
  const summary = { ...base, settledByPaymentMethod: resolvedSettled, cash: { ...base.cash, totalBalance: 7777, accountCount: 1 }, settledThisMonth: { competencia: CURRENT_MONTH, inflow: 1300, outflow: 50 } };
  return {
    state: { tab: "ext", accountId: null, target: null, ...state },
    onState: () => undefined,
    summary,
    summaryLoading: false,
    accounts: { items: [ACCOUNT], loading: false, failed: false, total: 1 },
    balances: { "acc-1": { accountId: "acc-1", openingBalance: 100, inflow: 500, outflow: 200, balance: 999 } },
    receivables: { items: [], loading: false, failed: false, total: 0, hasMore: false, loadingMore: false, loadMore: async () => undefined },
    payables: { items: [], loading: false, failed: false, total: 0, hasMore: false, loadingMore: false, loadMore: async () => undefined },
    entries: { items: [ENTRY], loading: false, failed: false, total: 1 },
    aggregates: {
      [AGGREGATE_KEYS.pending]: aggregate(0),
      [AGGREGATE_KEYS.account("acc-1")]: aggregate(0),
      [AGGREGATE_KEYS.accountReconciled("acc-1")]: aggregate(0),
      [AGGREGATE_KEYS.accountValue("acc-1")]: aggregate(0),
      [AGGREGATE_KEYS.accountDate("acc-1")]: aggregate(0),
      [AGGREGATE_KEYS.accountMonths("acc-1")]: aggregate(0, "month"),
    },
    policy: { canUnreconcile: false, delegatedToFinance: false },
    access: { readEntries: true, readTitles: true, readAccounts: true, pay: true, reconcile: true, createAccount: true },
    failed: false,
    stale: false,
    lastUpdatedAt: null,
    entryBusyId: null,
    entryMessage: null,
    onRetry: () => undefined,
    onNewAccount: () => undefined,
    onPay: () => undefined,
    onReconcile: () => undefined,
    onUnreconcile: () => undefined,
    ...over,
  };
}

const PM_GROUP = 'aria-label="Liquidado por meio de pagamento — clique para filtrar o extrato"';
const pmSlice = (html: string) => {
  const start = html.indexOf(PM_GROUP);
  assert.notEqual(start, -1, "o grupo de blocos de meio de pagamento está presente");
  return html.slice(start, start + 2000);
};

for (const [name, View] of [
  ["A", FinanceiroViewA],
] as const) {
  test(`T-08A-03 (${name}): os blocos de meio são botões clicáveis com rótulo PT-BR e líquido do servidor`, () => {
    const html = renderToStaticMarkup(<View {...model()} />);
    const pm = pmSlice(html);
    assert.match(pm, /<button[^>]*aria-pressed=/, "o bloco é um <button> (teclado e foco nativos)");
    assert.match(pm, new RegExp(paymentMethodLabel("pix")), "rótulo PT-BR do meio (Pix)");
    assert.match(pm, new RegExp(paymentMethodLabel("cash")), "rótulo PT-BR do meio (Dinheiro)");
    assert.match(pm, /R\$\s1\.000,00/, "o líquido do cash vem pronto do servidor");
    assert.doesNotMatch(pm, /payment_method|tenant/i, "sem termo técnico na UI");
  });

  test(`T-08A-03 (${name}): o bloco do meio ativo fica pressed quando o alvo é meio:<token>`, () => {
    const html = renderToStaticMarkup(<View {...model({}, SETTLED, { tab: "ext", target: "meio:pix", accountId: null })} />);
    const pm = pmSlice(html);
    assert.match(pm, /aria-pressed="true"/, "há um bloco pressionado");
    // o chip/rótulo do filtro aparece com o nome do meio
    assert.match(html, new RegExp(`Filtro:\\s*${paymentMethodLabel("pix")}`), "o filtro visível acima da lista mostra o meio escolhido");
  });

  test(`T-08A-03 (${name}): E4-A — settledByPaymentMethod ausente degrada SÓ o bloco; o resto renderiza`, () => {
    const html = renderToStaticMarkup(<View {...model({}, SETTLED_ABSENT)} />);
    assert.match(html, new RegExp(`data-aparencia="${name}"`), "a aparência inteira continua renderizando");
    assert.match(html, /meio de pagamento indispon[ií]vel/i, "o bloco de meio mostra estado honesto de indisponível");
    assert.doesNotMatch(pmSliceSafe(html), /aria-pressed/, "sem bloco clicável quando o campo falta");
  });
}

function pmSliceSafe(html: string): string {
  const start = html.indexOf(PM_GROUP);
  return start === -1 ? "" : html.slice(start, start + 2000);
}

for (const [name, View] of [["A", FinanceiroViewA]] as const) {
  test(`T-08A-03 (${name}): Outro usa o mesmo botão e estado ativo dos demais meios (P-R1850-1)`, () => {
    const settled: PaymentMethodSettlement[] = [...SETTLED, { paymentMethod: SETTLED_PAYMENT_METHOD_OTHER, inflow: 12, outflow: 0, net: 12, entryCount: 1 }];
    const html = renderToStaticMarkup(<View {...model({}, settled, { tab: "ext", target: "meio:other", accountId: null })} />);
    assert.match(html, /<button[^>]*aria-pressed="true"[^>]*aria-label="Outro:/);
    assert.match(html, /Filtro:\s*Outro/);
  });
}

test("T-08A-03: o clique no botão Outro seleciona o meio legado", () => {
  const picked: string[] = [];
  const block = PaymentMethodSettlementBlocks({
    settled: [{ paymentMethod: SETTLED_PAYMENT_METHOD_OTHER, inflow: 12, outflow: 0, net: 12, entryCount: 1 }],
    activeMethod: null,
    onPick: (method) => picked.push(method),
  });
  const [button] = React.Children.toArray(block.props.children);
  assert.ok(React.isValidElement<{ onClick: () => void }>(button));
  assert.equal(button.type, "button");
  button.props.onClick();
  assert.deepEqual(picked, [SETTLED_PAYMENT_METHOD_OTHER]);
});

// --------------------------------------------------- estado NAVEGÁVEL (a cadeia que o clique dispara)

test("T-08A-03: isFinanceTarget aceita meio:<token> do allowlist e Outro; recusa outros tokens", () => {
  for (const token of ["cash", "pix", "boleto", "card", "transfer", "check"]) {
    assert.equal(isFinanceTarget(`meio:${token}`), true, `meio:${token} é alvo válido`);
  }
  assert.equal(isFinanceTarget("meio:other"), true, "P-R1850-1 aprova o filtro de Outro");
  assert.equal(isFinanceTarget("meio:bitcoin"), false, "token fora do allowlist não é alvo");
  assert.equal(isFinanceTarget("meio:"), false);
});

test("T-08A-03: entriesFiltersFor(meio) seta paymentMethod no filtro do SERVIDOR (só no extrato/conciliação)", () => {
  assert.deepEqual(entriesFiltersFor({ tab: "ext", accountId: null, target: "meio:pix" }), { paymentMethod: "pix" });
  assert.deepEqual(entriesFiltersFor({ tab: "conc", accountId: null, target: "meio:boleto" }), { paymentMethod: "boleto" });
  // fora do extrato/conciliação (abas de títulos) o alvo de meio não vira filtro de lançamento
  assert.deepEqual(entriesFiltersFor({ tab: "rec", accountId: null, target: "meio:pix" }), {});
});

test("T-08A-03: targetLabel(meio:<token>) reusa o rótulo PT-BR do meio", () => {
  assert.equal(targetLabel("meio:pix"), paymentMethodLabel("pix"));
  assert.equal(targetLabel("meio:cash"), paymentMethodLabel("cash"));
});

test("T-08A-03: a requisição da LISTA do extrato carrega payment_method do alvo clicado (filtro NO SERVIDOR)", () => {
  // Cadeia completa do clique: alvo meio:pix → entriesFiltersFor → filtros → entriesListPath monta a querystring do
  // SERVIDOR. Sem a cadeia (mutação M13 = não enviar em filterQuery), o par payment_method some e a lista filtraria só
  // a página carregada no cliente — total/paginação desonestos (R-1850.1, critério 2).
  const path = entriesListPath(entriesFiltersFor({ tab: "ext", accountId: null, target: "meio:pix" }));
  assert.match(path, /[?&]payment_method=pix(&|$)/, "a lista pede payment_method=pix ao servidor");
  const outros = entriesListPath(entriesFiltersFor({ tab: "ext", accountId: null, target: "meio:other" }));
  assert.match(outros, /[?&]payment_method=other(&|$)/);
  const semMeio = entriesListPath(entriesFiltersFor({ tab: "ext", accountId: null, target: null }));
  assert.doesNotMatch(semMeio, /payment_method/, "sem meio escolhido, a lista não envia payment_method");
});

// --------------------------------------------------- E4-A no adapter (fail-closed do campo opcional)

const COMPLETE = {
  receivable: { openAmount: 2500, openCount: 3, overdueAmount: 500, overdueCount: 1, inDisputeCount: 0 },
  payable: { openAmount: 800, openCount: 2, overdueAmount: 0, overdueCount: 0, inDisputeCount: 1 },
  settledThisMonth: { competencia: "2026-07", inflow: 400, outflow: 120 },
  cash: { totalBalance: 1400, accountCount: 2, currency: "BRL" },
  cheques: { pendingReceivedCount: 1, pendingReceivedAmount: 700, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 1, linkedPendingAmount: 700 },
  cashFlow: [{ competencia: "2026-06", inflow: 300, outflow: 100 }],
  recentTitles: [],
};

test("E4-A: settledByPaymentMethod presente é lido (camel e snake)", () => {
  const withMethods = {
    data: {
      ...COMPLETE,
      settledByPaymentMethod: [
        { paymentMethod: "pix", inflow: 300, outflow: 50, net: 250, entryCount: 3 },
        { payment_method: "cash", inflow: 1000, outflow: 0, net: 1000, entry_count: 1 },
      ],
    },
  };
  const s = adaptFinancialSummaryResponse(withMethods, "api");
  assert.equal(s.source, "api");
  assert.equal(s.settledByPaymentMethod?.length, 2);
  assert.deepEqual(s.settledByPaymentMethod?.[0], { paymentMethod: "pix", inflow: 300, outflow: 50, net: 250, entryCount: 3 });
  assert.deepEqual(s.settledByPaymentMethod?.[1], { paymentMethod: "cash", inflow: 1000, outflow: 0, net: 1000, entryCount: 1 });
});

test("E4-A: campo ausente degrada SÓ o bloco — resumo continua api, settledByPaymentMethod undefined", () => {
  const s = adaptFinancialSummaryResponse({ data: COMPLETE }, "api");
  assert.equal(s.source, "api", "o resumo NÃO vira fallback por falta do campo novo");
  assert.equal(s.settledByPaymentMethod, undefined, "o bloco de meio degrada (campo ausente)");
  assert.equal(s.cash.totalBalance, 1400, "o resto do resumo renderiza normalmente");
});

test("E4-A: campo presente mas inválido degrada SÓ o bloco (não derruba o resumo)", () => {
  const bad = { data: { ...COMPLETE, settledByPaymentMethod: [{ paymentMethod: "pix", inflow: "300", outflow: 50, net: 250, entryCount: 3 }] } };
  const s = adaptFinancialSummaryResponse(bad, "api");
  assert.equal(s.source, "api");
  assert.equal(s.settledByPaymentMethod, undefined, "item inválido → bloco degrada, resumo intacto");
  const notArray = adaptFinancialSummaryResponse({ data: { ...COMPLETE, settledByPaymentMethod: {} } }, "api");
  assert.equal(notArray.source, "api");
  assert.equal(notArray.settledByPaymentMethod, undefined);
});

test("E4-A: um campo OBRIGATÓRIO ausente ainda invalida o resumo inteiro (fail-closed inalterado)", () => {
  const { totalBalance: _m, ...cash } = COMPLETE.cash;
  const s = adaptFinancialSummaryResponse({ data: { ...COMPLETE, cash } }, "api");
  assert.equal(s.source, "fallback", "o fail-closed dos campos obrigatórios não mudou");
});

test("B-61: cada meio mostra entradas e saídas separadas, com os valores do servidor", () => {
  const html = renderToStaticMarkup(React.createElement(PaymentMethodSettlementBlocks, { settled: SETTLED, activeMethod: null, onPick: () => undefined }));
  const plain = html.replace(/<[^>]+>/g, "").replace(/\s/g, " ");
  assert.match(plain, /Pix ?Entradas R\$ 300,00 · Saídas R\$ 50,00/);
  assert.doesNotMatch(plain, /250,00/, "o líquido não aparece no lugar das entradas");
  assert.match(html.replace(/\s/g, " "), /aria-label="Pix: entradas R\$ 300,00, saídas R\$ 50,00, 3 lançamentos/);
});

test("C-33: o meio sem Pix, dinheiro ou cartão não se chama 'Recebido no balcão'", () => {
  assert.equal(paymentMethodLabel("counter_received"), "Balcão, sem meio informado");
});
