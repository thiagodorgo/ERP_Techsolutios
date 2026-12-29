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

test("post-open reconciliation requires every captured fact to have its confirmed destination", () => {
  const captured = [
    ...approvals,
    { eventType: "WRITES_FROZEN" },
    { eventType: "EVENTS_CAPTURED", metadata: { eventCount: 1 } },
  ] as const;
  const pending = { eventType: "REENTRY_PENDING", metadata: { factRef: "fact_1", decisionCode: "KEEP_ERP_CONFIRMED" } } as const;
  const confirmation = {
    eventType: "REENTRY_CONFIRMED",
    metadata: { ...pending.metadata, destinationRef: "destination_1" },
  } as const;
  const reconciled = { eventType: "RECONCILED", metadata: { blockerCount: 0 } } as const;
  const finalized = { eventType: "FINALIZED" } as const;

  assert.throws(() => foldRollbackState("AFTER_OPEN", [...captured, pending, reconciled]),
    { message: "legacy_rollback_invalid_transition" });
  assert.throws(() => foldRollbackState("AFTER_OPEN", [...captured, pending, {
    ...confirmation, metadata: { ...confirmation.metadata, decisionCode: "REENTER_OLD" },
  }]), { message: "legacy_rollback_invalid_transition" });
  assert.throws(() => foldRollbackState("AFTER_OPEN", [...captured, pending, confirmation, {
    ...reconciled, metadata: { blockerCount: 1 },
  }]), { message: "legacy_rollback_invalid_transition" });
  assert.deepEqual(foldRollbackState("AFTER_OPEN", [...captured, pending, confirmation, reconciled, finalized]), {
    phase: "AFTER_OPEN",
    status: "FINALIZED",
    captured: 1,
    confirmed: 1,
  });
});
