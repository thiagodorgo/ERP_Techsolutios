import assert from "node:assert/strict";
import test from "node:test";

import { foldRollbackState } from "../src/modules/legacy-import/rollback.service.js";

test("the pre-open ledger cannot jump ahead of technical confirmation", () => {
  assert.throws(
    () => foldRollbackState("BEFORE_OPEN", [
      { eventType: "REQUESTED" },
      { eventType: "FINALIZED" },
    ]),
    { message: "legacy_rollback_invalid_transition" },
  );
});

const approvals = [
  { eventType: "REQUESTED" },
  { eventType: "PLATFORM_APPROVED" },
  { eventType: "GROUP_APPROVED" },
] as const;

test("before opening, authorization alone does not permit finalization", () => {
  const authorized = [
    ...approvals,
    { eventType: "PREOPEN_READY", metadata: { rehearsalRef: "rehearsal_1" } },
    { eventType: "PREOPEN_EXECUTED" },
    { eventType: "LEGACY_REOPEN_AUTHORIZED" },
  ] as const;

  assert.equal(foldRollbackState("BEFORE_OPEN", authorized).status, "LEGACY_REOPEN_AUTHORIZED");
  assert.throws(
    () => foldRollbackState("BEFORE_OPEN", [...authorized, { eventType: "FINALIZED" }]),
    { message: "legacy_rollback_invalid_transition" },
  );
});

test("before opening, finance can stamp once and the technical confirmation permits finalization", () => {
  const path = [
    ...approvals,
    { eventType: "FINANCE_APPROVED" },
    { eventType: "PREOPEN_READY", metadata: { rehearsalRef: "rehearsal_1" } },
    { eventType: "PREOPEN_EXECUTED" },
    { eventType: "LEGACY_REOPEN_AUTHORIZED" },
    { eventType: "LEGACY_REOPEN_CONFIRMED" },
    { eventType: "FINALIZED" },
  ] as const;
  assert.equal(foldRollbackState("BEFORE_OPEN", path).status, "FINALIZED");
  assert.equal(foldRollbackState("BEFORE_OPEN", [...path.slice(0, 3), ...path.slice(4)]).status, "FINALIZED");
  assert.throws(() => foldRollbackState("BEFORE_OPEN", [...path.slice(0, 4), path[3]]),
    { message: "legacy_rollback_invalid_transition" });
});

const scope = { tenantId: "tenant_1", importBatchId: "batch_1", rollbackId: "rollback_1" };
const capture = {
  ...scope, captureRef: "package_1", captureDigest: "a".repeat(64),
  totalCents: 1750, factRefs: ["fact_1", "fact_2"],
};
const proof = {
  ...scope,
  reportRef: "report_1",
  captureDigest: capture.captureDigest,
  report: { batchId: scope.importBatchId, status: "ready", integritySha256: "b".repeat(64), blockers: [] },
} as const;
const invalidTransition = { message: "legacy_rollback_invalid_transition" };

function capturedEvents(eventCount: number) {
  return [
    ...approvals,
    { eventType: "WRITES_FROZEN" },
    { eventType: "EVENTS_CAPTURED", metadata: {
      eventCount, captureRef: capture.captureRef, captureDigest: capture.captureDigest, totalCents: eventCount === 0 ? 0 : capture.totalCents,
    } },
  ].map((event) => ({ ...scope, ...event }));
}

function reentry(factRef: string) {
  const metadata = { factRef, decisionCode: "KEEP_ERP_CONFIRMED" };
  return {
    pending: { ...scope, eventType: "REENTRY_PENDING", metadata },
    confirmation: {
      ...scope,
      eventType: "REENTRY_CONFIRMED",
      metadata: { ...metadata, destinationRef: "destination_" + factRef },
    },
  };
}

const reconciled = {
  ...scope, eventType: "RECONCILED",
  metadata: { blockerCount: 0, reportRef: proof.reportRef, reportDigest: proof.report.integritySha256 },
};
const finalized = { ...scope, eventType: "FINALIZED" };

test("post-open reconciliation requires every captured fact to have its confirmed destination", () => {
  const captured = capturedEvents(2);
  const first = reentry("fact_1");
  const second = reentry("fact_2");
  const pending = [...captured, first.pending, second.pending];
  const partiallyConfirmed = [...pending, first.confirmation];
  const allConfirmed = [...partiallyConfirmed, second.confirmation];

  assert.throws(() => foldRollbackState("AFTER_OPEN", [...pending, reconciled], capture), invalidTransition);
  assert.throws(() => foldRollbackState("AFTER_OPEN", [...pending, {
    ...first.confirmation, metadata: { ...first.confirmation.metadata, decisionCode: "REENTER_OLD" },
  }], capture), invalidTransition);
  assert.throws(() => foldRollbackState("AFTER_OPEN", [...allConfirmed, {
    ...reconciled, metadata: { ...reconciled.metadata, blockerCount: 1 },
  }], capture), invalidTransition);
  assert.throws(
    () => foldRollbackState("AFTER_OPEN", [...partiallyConfirmed, first.confirmation, reconciled, finalized], capture),
    invalidTransition,
  );
  assert.deepEqual(foldRollbackState("AFTER_OPEN", [...allConfirmed, reconciled, finalized], capture, proof), {
    phase: "AFTER_OPEN",
    status: "FINALIZED",
    captured: 2,
    confirmed: 2,
  });
});

test("post-open reconciliation refuses an unrelated fact even when the count matches", () => {
  const captured = capturedEvents(1);
  const singleFactCapture = { ...capture, factRefs: ["fact_1"] };
  const unrelated = reentry("other_fact");
  assert.throws(() => foldRollbackState("AFTER_OPEN", [
    ...captured, unrelated.pending, unrelated.confirmation, reconciled, finalized,
  ], singleFactCapture), invalidTransition);
});

test("post-open confirmation must share the capture's organization, batch and rollback", () => {
  const fact = reentry("fact_1");
  const pending = [...capturedEvents(1), fact.pending];
  const singleFactCapture = { ...capture, factRefs: ["fact_1"] };

  for (const identity of [{ tenantId: "other_tenant" }, { importBatchId: "other_batch" }, { rollbackId: "other_rollback" }]) {
    assert.throws(
      () => foldRollbackState("AFTER_OPEN", [...pending, { ...fact.confirmation, ...identity }], singleFactCapture),
      invalidTransition,
    );
  }
});

test("post-open capture requires a matching package with unique references", () => {
  const captured = capturedEvents(2);
  assert.throws(() => foldRollbackState("AFTER_OPEN", captured), invalidTransition);
  assert.throws(
    () => foldRollbackState("AFTER_OPEN", captured, { ...capture, captureRef: "other_package" }),
    invalidTransition,
  );
  assert.throws(
    () => foldRollbackState("AFTER_OPEN", captured, { ...capture, factRefs: ["fact_1", "fact_1"] }),
    invalidTransition,
  );
  assert.equal(foldRollbackState("AFTER_OPEN", [
    ...capturedEvents(0), reconciled, finalized,
  ], { ...capture, factRefs: [], totalCents: 0 }, proof).status, "FINALIZED");
});


test("A-10: post-open capture rejects a ledger total or digest different from the captured package", () => {
  const events = capturedEvents(2);
  const announced = events[events.length - 1]!;
  for (const discrepancy of [{ totalCents: 1751 }, { captureDigest: "c".repeat(64) }]) {
    assert.throws(() => foldRollbackState("AFTER_OPEN", [
      ...events.slice(0, -1),
      { ...announced, metadata: { ...announced.metadata, ...discrepancy } },
    ], capture), invalidTransition);
  }
});

test("A-10: post-open finalization needs a ready reconciliation for the exact capture", () => {
  const empty = { ...capture, factRefs: [], totalCents: 0 };
  const ledger = [...capturedEvents(0), reconciled, finalized];
  for (const evidence of [
    undefined,
    { ...proof, reportRef: "unrelated_report" },
    { ...proof, rollbackId: "previous_rollback" },
    { ...proof, captureDigest: "c".repeat(64) },
    { ...proof, report: { ...proof.report, batchId: "other_batch" } },
    { ...proof, report: { ...proof.report, status: "blocked" as const } },
    { ...proof, report: { ...proof.report, blockers: [{ code: "COUNT_UNEXPLAINED" as const, dimension: "counts" }] } },
    { ...proof, report: { ...proof.report, integritySha256: "d".repeat(64) } },
  ]) {
    assert.throws(() => foldRollbackState("AFTER_OPEN", ledger, empty, evidence), invalidTransition);
  }
  assert.equal(foldRollbackState("AFTER_OPEN", ledger, empty, proof).status, "FINALIZED");
});

test("F1: pre-open readiness requires the rehearsal reference", () => {
  assert.throws(() => foldRollbackState("BEFORE_OPEN", [...approvals, { eventType: "PREOPEN_READY" }]),
    invalidTransition);
});
