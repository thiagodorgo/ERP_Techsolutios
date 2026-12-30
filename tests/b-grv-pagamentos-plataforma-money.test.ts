import assert from "node:assert/strict";
import test from "node:test";

import {
  buildLedgerSnapshot,
  ImpoundPaymentLedgerError,
  type CreateLedgerInput,
} from "../src/modules/impound-payments/impound-payment-ledger.service.js";

const businessAt = new Date("2030-01-02T00:00:00.000Z");

function charge(serviceDueCents: number): CreateLedgerInput {
  return {
    tenantId: "20000000-0000-4000-8000-000000000001",
    yardId: "30000000-0000-4000-8000-000000000001",
    intentId: "40000000-0000-4000-8000-000000000001",
    operation: "charge:pix",
    serviceDueCents,
    platformMarginPercentage: "0",
    yardAmountCents: serviceDueCents,
    managerAmountCents: 0,
    yardRecipientRef: "yard:resolved-server-side",
    managerRecipientRef: "",
    platformRecipientRef: "PLATFORM_MARGIN",
    tariff: {
      id: "10000000-0000-4000-8000-000000000001",
      provider: "stripe",
      currency: "BRL",
      paymentMethod: "pix",
      cardRegion: "not_applicable",
      installmentCount: 0,
      fixedFeeCents: 100,
      percentageRateMicros: 0,
      calculationRule: "gross_up_minimum_net_v1",
      effectiveFrom: businessAt,
      createdBy: null,
      createdAt: businessAt,
    },
    chargeBusinessAt: businessAt,
    createdBy: null,
  };
}

test("T-01b aceita o bruto exatamente no teto Stripe e preserva o devido", () => {
  const snapshot = buildLedgerSnapshot(charge(99_999_899));
  assert.equal(snapshot.amountCents, 99_999_999);
  assert.equal(snapshot.serviceDueCents, 99_999_899);
  assert.equal(snapshot.providerFeeCents, 100);
});

test("T-01b recusa bruto um centavo acima do teto embora o devido caiba", () => {
  assert.throws(
    () => buildLedgerSnapshot(charge(99_999_900)),
    (error) => error instanceof ImpoundPaymentLedgerError &&
      error.statusCode === 422 && error.reason === "amount_above_provider_limit",
  );
});

for (const [due, rate, tariffRate, fixedFee, margin, gross, fee] of [
  [10_000, "2.5", 0, 100, 250, 10_350, 100],
  [10_000, "2.5", 3_990_000, 39, 250, 10_717, 467],
  [10_000, "0", 1_190_000, 0, 0, 10_121, 121],
  [335, "10", 3_990_000, 39, 34, 425, 56],
  [1, "2.5", 3_990_000, 39, 0, 42, 41],
] as const) {
  test(`T-01a preserva devido ${due} e calcula bruto ${gross} em centavos`, () => {
    const input = charge(due);
    const snapshot = buildLedgerSnapshot({
      ...input,
      // A taxa só entra no bruto quando a cobrança leva a divisão pelo Stripe.
      hasPlatformSplit: true,
      platformMarginPercentage: rate,
      tariff: { ...input.tariff, percentageRateMicros: tariffRate, fixedFeeCents: fixedFee },
    });
    assert.equal(snapshot.serviceDueCents, due);
    assert.equal(snapshot.platformMarginCents, margin);
    assert.equal(snapshot.amountCents, gross);
    assert.equal(snapshot.providerFeeCents, fee);
  });
}
