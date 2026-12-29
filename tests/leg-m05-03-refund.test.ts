import assert from "node:assert/strict";
import test from "node:test";

import { splitRefundBeforePayoutRelease } from "../src/modules/payouts/payout-refund.service.js";

test("T-17 rateia 50,00 entre hold de 92,00 e residual de 7,00, sem perder centavos", () => {
  assert.deepEqual(splitRefundBeforePayoutRelease({
    holdRemainingCents: 9_200n,
    residualRemainingCents: 700n,
    refundCents: 5_000n,
  }), {
    holdRefundCents: 4_646n,
    residualRefundCents: 354n,
    holdRemainingCents: 4_554n,
    residualRemainingCents: 346n,
  });
});

test("T-17 arredonda meio centavo no hold e mantém o complemento no residual", () => {
  assert.deepEqual(splitRefundBeforePayoutRelease({
    holdRemainingCents: 1n,
    residualRemainingCents: 1n,
    refundCents: 1n,
  }), {
    holdRefundCents: 1n,
    residualRefundCents: 0n,
    holdRemainingCents: 0n,
    residualRemainingCents: 1n,
  });
});

test("T-17 estorno integral conserva centavos quando só um saldo está disponível", () => {
  for (const [hold, residual] of [[0n, 250n], [250n, 0n]] as const) {
    assert.deepEqual(splitRefundBeforePayoutRelease({
      holdRemainingCents: hold,
      residualRemainingCents: residual,
      refundCents: 250n,
    }), {
      holdRefundCents: hold,
      residualRefundCents: residual,
      holdRemainingCents: 0n,
      residualRemainingCents: 0n,
    });
  }
});

test("T-17 recusa estorno acima do saldo remanescente, saldo negativo ou valor não positivo", () => {
  for (const [hold, residual, refund] of [
    [4_554n, 346n, 4_901n],
    [0n, 0n, 1n],
    [-1n, 2n, 1n],
    [2n, -1n, 1n],
    [100n, 10n, 0n],
    [100n, 10n, -1n],
  ] as const) {
    assert.throws(() => splitRefundBeforePayoutRelease({
      holdRemainingCents: hold,
      residualRemainingCents: residual,
      refundCents: refund,
    }), { reason: "invalid_refund_balance" });
  }
});
