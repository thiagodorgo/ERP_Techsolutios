import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 fiscal: fecha por tipo, série e situação", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.fiscal.push({
    documentKey: "fiscal-2",
    type: "CTE",
    series: "S2",
    status: "rejected",
    sourceCount: 2,
    targetCount: 2,
  });

  const report = reconcileLegacySnapshot(snapshot);

  assert.deepEqual(report.fiscal.groups, [
    { type: "CTE", series: "S2", status: "rejected", sourceCount: 2, targetCount: 2, differenceCount: 0 },
    { type: "NFSE", series: "S1", status: "confirmed", sourceCount: 1, targetCount: 1, differenceCount: 0 },
  ]);
  assert.equal(report.fiscal.differenceCount, 0);
});
