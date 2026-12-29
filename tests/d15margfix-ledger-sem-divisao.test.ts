// d15margfix · CA-4 (dinheiro): cobrança Stripe SEM divisão nunca inclui a taxa da plataforma no valor do pagador.
// "dívida 10000 + tarifa 100, sem divisão, cobra 10100 com qualquer percentual. A taxa só entra quando a mesma cobrança
// leva a divisão; o livro registra o que foi cobrado de verdade." Vermelho sem o conserto no construtor do livro.

import assert from "node:assert/strict";
import test from "node:test";

import { buildLedgerSnapshot, type CreateLedgerInput } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";

const tariff: ProviderTariff = {
  id: "10000000-0000-4000-8000-000000000001",
  provider: "stripe",
  currency: "BRL",
  paymentMethod: "pix",
  cardRegion: "not_applicable",
  installmentCount: 0,
  fixedFeeCents: 100,
  percentageRateMicros: 0,
  calculationRule: "gross_up_minimum_net_v1",
  effectiveFrom: new Date("2030-01-01T00:00:00.000Z"),
  createdBy: null,
  createdAt: new Date("2030-01-01T00:00:00.000Z"),
};

const base: CreateLedgerInput = {
  tenantId: "20000000-0000-4000-8000-000000000001",
  yardId: "30000000-0000-4000-8000-000000000001",
  intentId: "40000000-0000-4000-8000-000000000001",
  operation: "charge",
  serviceDueCents: 10_000,
  platformMarginPercentage: "2.5",
  yardAmountCents: 8_000,
  managerAmountCents: 2_000,
  yardRecipientRef: "yard:resolved-server-side",
  managerRecipientRef: "manager:resolved-server-side",
  platformRecipientRef: "PLATFORM_MARGIN",
  tariff,
  chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"),
  createdBy: "50000000-0000-4000-8000-000000000001",
};

test("CA-4 · sem divisão o pagador paga só dívida + tarifa (10100), com qualquer percentual", () => {
  // `hasPlatformSplit` ausente = sem divisão (fail-closed).
  const snapshot = buildLedgerSnapshot(base);
  assert.equal(snapshot.amountCents, 10_100);
  assert.equal(snapshot.providerFeeCents, 100);
  assert.equal(snapshot.platformMarginCents, 0);
  assert.equal(snapshot.platformMarginPercentage, "0");
  assert.ok(snapshot.parts.every((part) => part.kind !== "PLATFORM_MARGIN"), "sem parcela de margem no livro");

  for (const rate of ["0", "1", "2.5", "100"]) {
    const withRate = buildLedgerSnapshot({ ...base, platformMarginPercentage: rate });
    assert.equal(withRate.amountCents, 10_100, `percentual ${rate}% sem divisão ainda cobra só dívida + tarifa`);
    assert.equal(withRate.platformMarginCents, 0, `percentual ${rate}% sem divisão não lança margem`);
  }
});

test("CA-4 · a taxa só entra quando a mesma cobrança leva a divisão", () => {
  const withSplit = buildLedgerSnapshot({ ...base, hasPlatformSplit: true });
  assert.equal(withSplit.amountCents, 10_350);
  assert.equal(withSplit.platformMarginCents, 250);
  assert.deepEqual(withSplit.parts.find((part) => part.kind === "PLATFORM_MARGIN"), {
    kind: "PLATFORM_MARGIN", amountCents: 250, recipientRef: "PLATFORM_MARGIN",
  });
});