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
    { eventType: "PREOPEN_READY" },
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
    { eventType: "PREOPEN_READY" },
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
const capture = { ...scope, captureRef: "package_1", factRefs: ["fact_1", "fact_2"] };
const invalidTransition = { message: "legacy_rollback_invalid_transition" };

function capturedEvents(eventCount: number) {
  return [
    ...approvals,
    { eventType: "WRITES_FROZEN" },
    { eventType: "EVENTS_CAPTURED", metadata: { eventCount, captureRef: capture.captureRef } },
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

const reconciled = { ...scope, eventType: "RECONCILED", metadata: { blockerCount: 0 } };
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
    ...reconciled, metadata: { blockerCount: 1 },
  }], capture), invalidTransition);
  assert.throws(
    () => foldRollbackState("AFTER_OPEN", [...partiallyConfirmed, first.confirmation, reconciled, finalized], capture),
    invalidTransition,
  );
  assert.deepEqual(foldRollbackState("AFTER_OPEN", [...allConfirmed, reconciled, finalized], capture), {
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
  ], { ...capture, factRefs: [] }).status, "FINALIZED");
});
