import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 dinheiro: diferença plantada aparece exatamente em centavos e bloqueia", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.money[0]!.target.paidCents = "975";

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.equal(report.money.totals.paid.differenceCents, "25");
  assert.deepEqual(report.blockers, [
    { code: "MONEY_UNEXPLAINED", dimension: "money.paid", differenceCents: "25" },
  ]);
});

test("B-LEG-M14-09 dinheiro: sem diferença emite zero e preserva as seis dimensões", () => {
  const report = reconcileLegacySnapshot(syntheticReconciliationSnapshot());

  assert.equal(report.money.unexplainedDifferenceCents, "0");
  assert.deepEqual(Object.keys(report.money.totals), [
    "calculated", "charged", "paid", "refunded", "net", "balance",
  ]);
  assert.equal(report.integritySha256.length, 64);
});
