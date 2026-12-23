import assert from "node:assert/strict";
import test from "node:test";

import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 mídia: fecha referências × objetos e aponta ausências", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.media = [
    { referenceKey: "media-1", objectPresent: true, requiredForCutover: true },
    { referenceKey: "media-2", objectPresent: true, requiredForCutover: false },
    { referenceKey: "media-3", objectPresent: false, requiredForCutover: false },
  ];

  const report = reconcileLegacySnapshot(snapshot);

  assert.deepEqual(report.media, { references: 3, objects: 2, missing: 1, requiredMissing: 0 });
  assert.equal(report.status, "ready");
});

test("B-LEG-M14-09 mídia: referência indispensável ausente bloqueia o corte", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.media.push({ referenceKey: "media-required", objectPresent: false, requiredForCutover: true });

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.equal(report.media.requiredMissing, 1);
  assert.deepEqual(report.blockers, [
    { code: "MEDIA_REQUIRED_MISSING", dimension: "media", differenceCount: 1 },
  ]);
});

test("B-LEG-M14-09 paridade: total do relatório velho sem correspondência acende PARITY_UNEXPLAINED", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.parity.push({ reportCode: "legacy-total-2", sourceCents: "500", targetCents: "499" });

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.deepEqual(report.blockers, [
    { code: "PARITY_UNEXPLAINED", dimension: "parity.legacy-total-2", differenceCents: "1" },
  ]);
  const row = report.parity.find((item) => item.reportCode === "legacy-total-2")!;
  assert.equal(row.differenceCents, "1");
});

test("B-LEG-M14-09 fiscal: divergência por tipo/série/situação bloqueia com a contagem exata", () => {
  const snapshot = syntheticReconciliationSnapshot();
  snapshot.fiscal[0]!.targetCount = 0;

  const report = reconcileLegacySnapshot(snapshot);

  assert.equal(report.status, "blocked");
  assert.equal(report.fiscal.differenceCount, 1);
  assert.deepEqual(report.blockers, [
    { code: "FISCAL_UNEXPLAINED", dimension: "fiscal", differenceCount: 1 },
  ]);
});
