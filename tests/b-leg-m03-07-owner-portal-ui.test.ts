import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shouldContinuePaymentPolling } from "../portals/owner-portal/src/payment-view-model.js";

test("T-1: polling para no teto de 12 tentativas ou quando a jornada é interrompida", () => {
  assert.equal(shouldContinuePaymentPolling(0, false), true);
  assert.equal(shouldContinuePaymentPolling(11, false), true);
  assert.equal(shouldContinuePaymentPolling(12, false), false);
  assert.equal(shouldContinuePaymentPolling(13, false), false);
  assert.equal(shouldContinuePaymentPolling(1, true), false);
});

test("07b: a referência do pagamento discrimina a tarifa do meio de pagamento e a taxa da plataforma", () => {
  const reference = readFileSync(new URL(
    "../docs/claude-code-handoff/screen-refs/owner-portal-payment.reference.html", import.meta.url,
  ), "utf8");
  const amounts = [...reference.matchAll(/<dt>([^<]+)<\/dt>\s*<dd>R\$\s+([\d,]+)<\/dd>/g)];
  assert.deepEqual(amounts.map(([, label]) => label), [
    "Valor devido ao pátio",
    "Taxa da plataforma",
    "Tarifa do meio de pagamento",
    "Total a pagar",
  ]);
  const cents = amounts.map(([, , label]) => Number(label.replace(",", "")));
  assert.equal(cents.at(-1), cents[0] + cents[1] + cents[2]);
});
