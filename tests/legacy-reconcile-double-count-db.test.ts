import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot, LegacyReconciliationError } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 mesma baixa idêntica não conta duas vezes", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.money.push(structuredClone(snapshot.money[0]!));

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.money.uniqueSettlements, 1);
  assert.equal(report.money.duplicateSettlementsIgnored, 1);
  assert.equal(report.money.totals.paid.sourceCents, "1000");
});

test("B-LEG-M14-09 mesma chave com valores diferentes falha fechado", () => {
  const snapshot = syntheticReconciliationSnapshot();
  const conflict = structuredClone(snapshot.money[0]!);
  conflict.source.paidCents = "2000";
  snapshot.money.push(conflict);

  assert.throws(
    () => reconcileLegacySnapshot(snapshot),
    (error: unknown) => error instanceof LegacyReconciliationError && error.reason === "conflicting_duplicate_settlement",
  );
});
