import assert from "node:assert/strict";
import test from "node:test";
import { parsePaidCentsPreserveAbsent } from "../src/modules/payouts/payout-settlement.service.js";

test("preserva paidCents ausente, zero explícito e parcial conhecido", () => {
  const grossCents = 10_000;
  assert.equal(parsePaidCentsPreserveAbsent({}), undefined);
  assert.equal(parsePaidCentsPreserveAbsent({ paidCents: 0 }), 0);
  assert.equal(parsePaidCentsPreserveAbsent({ paidCents: 2_500 }), 2_500);
  assert.ok(2_500 < grossCents);
});
