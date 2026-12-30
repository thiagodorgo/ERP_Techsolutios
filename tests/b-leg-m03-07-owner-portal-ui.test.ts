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

test("07b: a referência reserva as tarifas por forma para o detalhe selecionado", () => {
  const reference = readFileSync(new URL(
    "../docs/claude-code-handoff/screen-refs/owner-portal-payment.reference.html", import.meta.url,
  ), "utf8");
  const initial = reference.match(/<section[^>]+aria-labelledby="amounts-heading">([\s\S]*?)<\/section>/)?.[1] ?? "";
  assert.match(initial, /<dt>Valor devido ao pátio<\/dt>/);
  assert.match(initial, /<dt>Taxa da plataforma<\/dt>/);
  assert.doesNotMatch(initial, /Tarifa|Total a pagar/);
  assert.deepEqual([...reference.matchAll(/data-method="([^"]+)"/g)].map(([, method]) => method), [
    "pix", "credit_card",
  ]);
  assert.match(reference, /<dt id="method-fee-label"><\/dt><dd id="method-fee"><\/dd>/);
  assert.match(reference, /<dt>Total a pagar<\/dt><dd id="method-total"><\/dd>/);
});
