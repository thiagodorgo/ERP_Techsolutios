import assert from "node:assert/strict";
import test from "node:test";

import {
  dispatchNativePayout,
  PayoutProviderCapabilityError,
  type PayoutProviderCapabilities,
} from "../src/modules/payouts/payout-provider-capability.types.js";

const completeCapabilities = {
  splitAtCharge: true,
  holdTransfer: true,
  individualSettlement: true,
  partialHeldUntilFull: true,
  proportionalReversal: true,
} as const satisfies PayoutProviderCapabilities;

const capabilityNames = Object.keys(completeCapabilities) as (keyof typeof completeCapabilities)[];

function assertDispatchRefused(
  connection: Parameters<typeof dispatchNativePayout>[0],
  missingCapabilities: readonly (keyof PayoutProviderCapabilities)[],
) {
  let dispatchCalls = 0;

  assert.throws(
    () => dispatchNativePayout(connection, () => {
      dispatchCalls += 1;
    }),
    (error: unknown) => {
      assert.ok(error instanceof PayoutProviderCapabilityError);
      assert.equal(error.code, "PAYOUT_PROVIDER_CAPABILITIES_REQUIRED");
      assert.deepEqual(error.missingCapabilities, missingCapabilities);
      return true;
    },
  );
  assert.equal(dispatchCalls, 0);
}

for (const capability of capabilityNames) {
  test(`T-28 · split nativo recusa ausência de ${capability} antes do despacho`, () => {
    const { [capability]: _missing, ...capabilities } = completeCapabilities;
    assertDispatchRefused({ capabilities }, [capability]);
  });
}

test("T-28 · split nativo recusa capacidades não declaradas", () => {
  assertDispatchRefused({}, capabilityNames);
});

test("T-28 · split nativo recusa capacidades falsas ou indefinidas", () => {
  assertDispatchRefused({
    capabilities: { ...completeCapabilities, holdTransfer: false, partialHeldUntilFull: undefined },
  }, ["holdTransfer", "partialHeldUntilFull"]);
});

test("T-28 · split nativo despacha uma vez com todas as capacidades", async () => {
  let dispatchCalls = 0;

  const result = await dispatchNativePayout({ capabilities: completeCapabilities }, async () => {
    dispatchCalls += 1;
    return "despachado";
  });

  assert.equal(result, "despachado");
  assert.equal(dispatchCalls, 1);
});
