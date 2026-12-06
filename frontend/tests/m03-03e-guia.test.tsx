import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("T-E20 bloco CSS isolado: foco usa token e regras ficam sob a guia", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const start = "/* B-LEG-M03-03e guia de debitos */";
  const end = "/* fim B-LEG-M03-03e */";
  assert.equal(css.split(start).length, 2);
  assert.equal(css.split(end).length, 2);
  const block = css.split(start)[1]?.split(end)[0] ?? "";
  assert.match(block, /outline: 2px solid var\(--ps-foco\); \/\* M03-03e focus \*\//);
  assert.doesNotMatch(block, /#[\da-fA-F]{3,8}\b|rgba?\(/);
  const selectors = [...block.matchAll(/(?:^|})\s*([^{}]+)\s*\{/g)].map((match) => match[1]?.trim());
  assert.ok(selectors.length > 0);
  assert.ok(selectors.every((selector) => selector?.startsWith(".m03-guia-debitos")), selectors.join(" | "));
});
