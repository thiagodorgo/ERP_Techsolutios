import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { adaptStatement } from "../src/modules/patios/charges/charges.adapter";
import { GuiaDebitos } from "../src/modules/patios/charges/components/GuiaDebitos";

const processId = "11111111-1111-4111-8111-111111111111";

function fixture(total: unknown = "100.00") {
  return {
    processId,
    currency: "BRL",
    lines: [
      { id: "linha-1", kind: "ADDITIONAL", serviceCatalogName: "Serviço A", quantity: "1.00", unitAmount: "40.00", totalAmount: "40.00", currency: "BRL" },
      { id: "linha-2", kind: "ADDITIONAL", serviceCatalogName: "Serviço B", quantity: "1.00", unitAmount: "59.99", totalAmount: "59.99", currency: "BRL" },
    ],
    subtotals: [{ kind: "ADDITIONAL", total: "100.00", paid: "7.00", balance: "92.99" }],
    total, paidTotal: "7.00", balance: "92.99", asOfSource: "now", projectedLines: null,
    projectedTotal: null, projectedBalance: null, projectionBlocked: null,
    cap: null, asOf: "2026-12-06T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
  };
}

test("T-E10 dinheiro só formatado: total e saldo são os do servidor, mesmo quando linhas divergem", () => {
  const statement = adaptStatement(fixture());
  assert.ok(statement);
  assert.equal(statement.total, "100.00");
  assert.equal(statement.balance, "92.99");
  const html = renderToStaticMarkup(createElement(GuiaDebitos, {
    statement, loading: false, error: null, denied: false, canCreate: false, onRetry: () => {}, onLaunch: () => {},
  }));
  assert.match(html, /R\$\s*100,00/);
  assert.match(html, /R\$\s*92,99/);
  assert.match(html, /Serviço A/);
  assert.match(html, /Serviço B/);
  assert.doesNotMatch(html, /93,00/);
});

test("T-E10 contrato: dinheiro numérico não é arredondado pelo cliente", () => {
  assert.equal(adaptStatement(fixture(100)), null);
});
