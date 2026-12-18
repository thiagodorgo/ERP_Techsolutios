import assert from "node:assert/strict";
import test from "node:test";

import {
  ProviderTariffError,
  calculateStripeGrossUp,
} from "../src/modules/subscription-billing/providers/provider-tariff.service.js";

test("T-TAR-03 gross up minimo inclui margem e usa arredondamento para cima", () => {
  const result = calculateStripeGrossUp({
    serviceDueCents: 10_000,
    platformMarginCents: 250,
    fixedFeeCents: 100,
    percentageRateMicros: 2_500_000,
  });

  assert.deepEqual(result, {
    baseCents: 10_250,
    providerFeeCents: 366,
    amountCents: 10_616,
  });
  assert.equal(result.amountCents - result.providerFeeCents, 10_250);
  assert.ok(result.amountCents - 1 - (100 + Math.ceil(((result.amountCents - 1) * 2_500_000) / 100_000_000)) < 10_250);
});

test("T-TAR-03 calculo recusa taxa impossivel e overflow sem float silencioso", () => {
  assert.throws(
    () => calculateStripeGrossUp({ serviceDueCents: 100, platformMarginCents: 0, fixedFeeCents: 0, percentageRateMicros: 100_000_000 }),
    ProviderTariffError,
  );
  assert.throws(
    () => calculateStripeGrossUp({ serviceDueCents: Number.MAX_SAFE_INTEGER, platformMarginCents: 1, fixedFeeCents: 0, percentageRateMicros: 0 }),
    ProviderTariffError,
  );
});
