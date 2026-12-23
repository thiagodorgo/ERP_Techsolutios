import assert from "node:assert/strict";
import test from "node:test";

import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";

const tariff: ProviderTariff = {
  id: "10000000-0000-4000-8000-000000000001",
  provider: "stripe",
  currency: "BRL",
  paymentMethod: "pix",
  cardRegion: "not_applicable",
  installmentCount: 0,
  fixedFeeCents: 100,
  percentageRateMicros: 2500000,
  calculationRule: "gross_up_minimum_net_v1",
  effectiveFrom: new Date("2030-01-01T00:00:00.000Z"),
  createdBy: null,
  createdAt: new Date("2030-01-01T00:00:00.000Z"),
};

test("T-F2-01 conta unica cobra uma vez e ledger fecha destinos mais tarifa igual ao total", () => {
  const snapshot = buildLedgerSnapshot({
    tenantId: "20000000-0000-4000-8000-000000000001",
    yardId: "30000000-0000-4000-8000-000000000001",
    intentId: "40000000-0000-4000-8000-000000000001",
    operation: "charge",
    serviceDueCents: 10000,
    platformMarginPercentage: "2.5",
    yardAmountCents: 8000,
    managerAmountCents: 2000,
    yardRecipientRef: "yard:resolved-server-side",
    managerRecipientRef: "manager:resolved-server-side",
    platformRecipientRef: "platform:resolved-server-side",
    tariff,
    chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"),
    createdBy: "50000000-0000-4000-8000-000000000001",
  });
  assert.equal(snapshot.parts.reduce((sum, part) => sum + part.amountCents, 0) + snapshot.providerFeeCents, snapshot.amountCents);
  assert.equal(snapshot.platformMarginCents, 250);
  assert.equal(snapshot.serviceDueCents, 10000);
  assert.match(snapshot.externalReference, /^pcl_[a-f0-9]{32}$/);
});
