import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom } from "./helpers/mini-dom";

// Integração dos blocos do ensaio (B-69 e C-33): a conta que deixa diária de fora por falta de tarifa diz isso ao lado do
// saldo, na guia da ficha e na quitação; e o meio do balcão tem um nome só no sistema.
process.env.VITE_USE_MOCKS = "false";
installMiniDom();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { GuiaDebitos } = await import("../src/modules/patios/charges/components/GuiaDebitos");
const { QuitacaoPanel } = await import("../src/modules/patios/release/components/QuitacaoPanel");
const { CASH_METHOD_LABELS } = await import("../src/modules/patios/cash/components/CaixaBlocos");
const { deriveReleaseGate, receiptMethodLabel } = await import("../src/modules/patios/release/release.adapter");
const { ResumoLiberacao } = await import("../src/modules/patios/release/components/ResumoLiberacao");
const { paymentMethodLabel } = await import("../src/modules/finance/entries/useFinanceActions");

const h = React.createElement;
const noop = () => {};
const BLOCKS = "O carro não sai enquanto a tarifa não for cadastrada.";
const NO_TARIFF = { code: "NO_CURRENT_TARIFF", message: "Falta tarifa para 3 diárias.", count: 3 };
const NO_SERVICE = { code: "NO_DAILY_SERVICE", message: "O perfil deste convênio não tem serviço de diária.", count: 3 };

function statement(extra: Record<string, unknown> = {}) {
  const adapted = adaptStatement({
    processId: "11111111-1111-4111-8111-111111111111", currency: "BRL", lines: [], subtotals: [], total: "0.00",
    paidTotal: "0.00", balance: "0.00", asOfSource: "now", projectedLines: null, projectedTotal: null,
    projectedBalance: null, projectionBlocked: null, cap: null, asOf: "2027-01-02T12:00:00.000Z",
    reconciliationPending: false, overAccruedDailies: 0, ...extra,
  });
  assert.ok(adapted);
  return adapted;
}
const wrap = (node: React.ReactNode) => renderToStaticMarkup(
  h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node)))),
);
const SCREENS: readonly [string, (value: ReturnType<typeof statement>) => string][] = [
  ["guia da ficha", (value) => wrap(h(GuiaDebitos, { statement: value, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop }))],
  ["quitação", (value) => wrap(h(QuitacaoPanel, { statement: value, settleResult: null, canSettle: true, busy: false, onSettle: noop }))],
];

for (const [name, render] of SCREENS) {
  test(`B-69: a ${name} avisa quantas diárias estão sem tarifa`, () => {
    const html = render(statement({ dailyPending: NO_TARIFF }));
    assert.ok(html.includes(NO_TARIFF.message));
    assert.ok(html.includes(BLOCKS));
  });
  test(`B-69: a ${name}, sem serviço de diária, mostra só a frase do servidor`, () => {
    const html = render(statement({ dailyPending: NO_SERVICE }));
    assert.ok(html.includes(NO_SERVICE.message));
    assert.ok(!html.includes(BLOCKS));
  });
  test(`B-69: a ${name}, sem pendência, não avisa`, () => {
    for (const extra of [{}, { dailyPending: null }, { dailyPending: { code: "NO_CURRENT_TARIFF" } }]) {
      assert.ok(!render(statement(extra)).includes(BLOCKS));
    }
  });
}

// Uma diária lançada e paga e outra sem tarifa: saldo zero não é "quitado".
const PAID = {
  lines: [{ id: "22222222-2222-4222-8222-222222222222", kind: "DAILY", description: "Diária", quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", occurredAt: "2027-01-01T12:00:00.000Z", settledAt: "2027-01-01T13:00:00.000Z" }],
  total: "50.00", paidTotal: "50.00", balance: "0.00",
};
test("B-69: com diária sem tarifa a quitação não diz que o veículo está quitado nem trava o botão", () => {
  const settled = "Este veículo já está quitado";
  const render = SCREENS[1][1];
  assert.ok(render(statement(PAID)).includes(settled), "controle: sem pendência, quitado");
  const html = render(statement({ ...PAID, dailyPending: NO_TARIFF }));
  assert.ok(html.includes(NO_TARIFF.message));
  assert.ok(!html.includes(settled));
});
test("B-69: o resumo e a lista da liberação mostram o débito pendente pela frase do servidor", () => {
  const release = { kind: "OWNER", legacyPaidInFull: false } as unknown as Parameters<typeof deriveReleaseGate>[0];
  const debts = (extra: Record<string, unknown>) => {
    const gate = deriveReleaseGate(release, [], statement({ ...PAID, ...extra }));
    return { gate, item: gate.find((entry) => entry.key === "debts_unsettled")! };
  };
  const summary = (gate: ReturnType<typeof deriveReleaseGate>) => wrap(h(ResumoLiberacao, { preconditions: gate, onlyPending: false, onTogglePending: noop, onGoTo: noop }));
  const clean = debts({});
  assert.equal(clean.item.satisfied, true);
  assert.match(summary(clean.gate), /Quitados/);
  const pending = debts({ dailyPending: NO_TARIFF });
  assert.equal(pending.item.satisfied, false);
  assert.equal(pending.item.detail, NO_TARIFF.message);
  assert.doesNotMatch(summary(pending.gate), /Quitados/);
});

test("C-33: o meio do balcão tem o mesmo nome no caixa, no recibo e no Financeiro", () => {
  assert.equal(paymentMethodLabel("counter_received"), "Balcão, sem meio informado");
  assert.equal(CASH_METHOD_LABELS.counter_received, "Balcão, sem meio informado");
  assert.equal(receiptMethodLabel("counter_received"), "Balcão, sem meio informado");
});
