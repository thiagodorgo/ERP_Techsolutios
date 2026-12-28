import assert from "node:assert/strict";
import test from "node:test";
import { shouldContinuePaymentPolling } from "../portals/owner-portal/src/payment-view-model.js";

test("T-1: polling para no teto de 12 tentativas ou quando a jornada é interrompida", () => {
  assert.equal(shouldContinuePaymentPolling(0, false), true);
  assert.equal(shouldContinuePaymentPolling(11, false), true);
  assert.equal(shouldContinuePaymentPolling(12, false), false);
  assert.equal(shouldContinuePaymentPolling(13, false), false);
  assert.equal(shouldContinuePaymentPolling(1, true), false);
});
