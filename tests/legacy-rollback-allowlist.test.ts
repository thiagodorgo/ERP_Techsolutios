import assert from "node:assert/strict";
import test from "node:test";

import {
  CUTOVER_EVENT_TYPES_BY_PHASE,
  isCutoverEventType,
  validateCutoverEventMetadata,
} from "../src/modules/legacy-import/cutover-events.js";
import { planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";

test("ledger: vocabulário fechado para cada fase do corte", () => {
  assert.deepEqual(CUTOVER_EVENT_TYPES_BY_PHASE, {
    BEFORE_OPEN: [
      "REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED",
      "PREOPEN_READY", "PREOPEN_EXECUTED", "LEGACY_REOPEN_AUTHORIZED", "LEGACY_REOPEN_CONFIRMED", "FINALIZED",
    ],
    AFTER_OPEN: [
      "REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED",
      "WRITES_FROZEN", "EVENTS_CAPTURED", "REENTRY_PENDING", "REENTRY_CONFIRMED", "RECONCILED", "FINALIZED",
    ],
  });
  for (const [phase, events] of Object.entries(CUTOVER_EVENT_TYPES_BY_PHASE)) {
    for (const event of events) assert.equal(isCutoverEventType(phase, event), true);
  }
  assert.equal(isCutoverEventType("BEFORE_OPEN", "WRITES_FROZEN"), false);
  assert.equal(isCutoverEventType("AFTER_OPEN", "PREOPEN_EXECUTED"), false);
  assert.equal(isCutoverEventType("DURING_OPEN", "REQUESTED"), false);
  assert.equal(isCutoverEventType("BEFORE_OPEN", "LOAD_COMPLETED"), false);
  assert.equal(isCutoverEventType("constructor", "REQUESTED"), false);
});

test("T-10 (ledger): aceita apenas metadados tipados e permitidos para o evento", () => {
  const metadata = {
    eventCount: 3,
    totalCents: 1200,
    captureDigest: "a".repeat(64),
    captureRef: "capture_42",
  };
  assert.deepEqual(validateCutoverEventMetadata("EVENTS_CAPTURED", metadata), metadata);
  assert.deepEqual(validateCutoverEventMetadata("REQUESTED", {}), {});
  assert.deepEqual(validateCutoverEventMetadata("REENTRY_PENDING", { decisionCode: "KEEP_ERP_CONFIRMED" }),
    { decisionCode: "KEEP_ERP_CONFIRMED" });
  assert.throws(() => validateCutoverEventMetadata("REQUESTED", metadata));
  for (const field of ["storageKey", "path", "tenant_id", "token", "payload", "fiscalBody", "email", "base64", "__proto__"]) {
    assert.throws(() => validateCutoverEventMetadata("EVENTS_CAPTURED", { ...metadata, [field]: "forbidden" }));
  }
  for (const invalid of [
    { eventCount: -1 }, { eventCount: 1.5 }, { eventCount: Number.NaN },
    { totalCents: Number.MAX_SAFE_INTEGER + 1 }, { captureDigest: "not-a-digest" },
    { captureRef: "bucket/key" }, { captureRef: { payload: "forbidden" } }, { captureRef: "" },
    { captureRef: "a".repeat(81) },
  ]) {
    assert.throws(() => validateCutoverEventMetadata("EVENTS_CAPTURED", invalid));
  }
  assert.throws(() => validateCutoverEventMetadata("EVENTS_CAPTURED", Object.create({ captureRef: "inherited" })));
  assert.throws(() => validateCutoverEventMetadata("EVENTS_CAPTURED", []));
  assert.throws(() => validateCutoverEventMetadata("EVENTS_CAPTURED", null));
  assert.throws(() => validateCutoverEventMetadata("constructor", {}));
});

test("A-08 · a captura usa apenas os campos autorizados do fato", () => {
  const scope = { tenantId: "organization", importBatchId: "batch", rollbackId: "rollback" };
  const t0 = "2027-01-01T00:00:00.000Z";
  const payment = {
    kind: "payment", sourceRef: "synthetic_payment", occurredAt: t0, cents: 720,
    confirmed: true, decision: "KEEP_ERP_CONFIRMED",
  } as const;
  const withPayload = Object.defineProperty({ ...payment }, "payload", {
    enumerable: true,
    get() { throw new Error("a captura leu o corpo do domínio"); },
  });
  const expected = planAfterOpenCapture(scope, t0, [payment]);
  assert.deepEqual(planAfterOpenCapture(scope, t0, [payment, withPayload]), expected);
  assert.deepEqual(planAfterOpenCapture(scope, t0, [{ ...payment, fiscalBody: "synthetic_body" }]), expected);
});
