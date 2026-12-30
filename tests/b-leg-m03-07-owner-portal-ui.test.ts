import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PAYMENT_ANNOUNCEMENT, classifyPayment, paymentFailureText, shouldContinuePaymentPolling } from "../portals/owner-portal/src/payment-view-model.js";
import { followPaymentCheckout, type PaymentIntent } from "../portals/owner-portal/src/api.js";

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

test("T-R1-F2/F3: estados financeiros, recuperação e anúncio acessível", () => {
  const pending: PaymentIntent = {
    method: "pix", status: "pending", expiresAt: "2027-01-01T12:00:00Z", checkoutAvailable: false,
    yardAmountLabel: "R$ 100,00", platformFeeLabel: "R$ 0,00", providerFeeLabel: "R$ 1,00", totalPayableLabel: "R$ 101,00",
  };
  assert.equal(classifyPayment(pending), "pending");
  assert.equal(classifyPayment({ ...pending, status: "funds_held" }), "pending");
  assert.equal(classifyPayment({ ...pending, status: "expired" }), "expired");
  assert.equal(classifyPayment({ ...pending, status: "settled", paidAmountLabel: "R$ 101,00" }), "confirmed");
  assert.equal(classifyPayment({ ...pending, status: "settled" }), "unavailable");
  assert.match(paymentFailureText("offline")[0], /sem conexão/);
  assert.match(paymentFailureText("error")[0], /Não foi possível/);
  assert.deepEqual(PAYMENT_ANNOUNCEMENT, { ariaLive: "polite" });
});

test("T-R1-F1/F4: referência distingue forma indisponível e início do pagamento", () => {
  const reference = readFileSync(new URL(
    "../docs/claude-code-handoff/screen-refs/owner-portal-payment.reference.html", import.meta.url,
  ), "utf8");
  const api = readFileSync(new URL("../portals/owner-portal/src/api.ts", import.meta.url), "utf8");
  assert.match(reference, /data-method="credit_card"[^>]+disabled/);
  assert.match(reference, /id="continue-payment" disabled>Continuar/);
  assert.match(reference, /<label for="pix-code">Código Pix<\/label>/);
  assert.match(reference, /aria-label="Pátio Sul"/);
  assert.match(api, /\.location\.assign\("\/portal\/v1\/owner\/payment-intent\/checkout"\);/);
});

test("T-R1-F4: checkout navega pelo próprio portal após o handoff sem JSON", async t => {
  const navigations: string[] = [];
  const checkout = { opener: {}, closed: false, close() { this.closed = true; },
    location: { href: "about:blank", assign: (path: string) => navigations.push(path) } };
  const handoffs: { opened: boolean; opener: unknown }[] = [];
  let opened = false;
  let allowTab = true;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { location: { assign: () => assert.fail("A consulta deve permanecer aberta") }, open(url: string, target: string) {
      assert.equal(url, "about:blank");
      assert.equal(target, "_blank");
      if (!allowTab) return null;
      opened = true;
      return checkout;
    } },
  });
  try {
    t.mock.method(globalThis, "fetch", async (path, options) => {
      handoffs.push({ opened, opener: checkout.opener });
      assert.equal(path, "/portal/v1/owner/payment-intent/checkout-handoff");
      assert.equal(options.method, "POST");
      assert.equal(options.body, "{}");
      return new Response(null, { status: 204 });
    });
    const result = await followPaymentCheckout("sessao-sintetica", new AbortController().signal);
    assert.equal(result.kind, "ok");
    assert.deepEqual(navigations, ["/portal/v1/owner/payment-intent/checkout"]);
    assert.deepEqual(handoffs, [{ opened: true, opener: null }]);
    allowTab = false;
    assert.equal((await followPaymentCheckout("sessao-sintetica", new AbortController().signal)).kind, "checkout_window_blocked");
    assert.equal(handoffs.length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
