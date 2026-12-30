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
test("T-16/T-19 · captura inclui T0, exige alçada financeira e veda replay confirmado", async () => {
  const { planAfterOpenCapture } = await import("../src/modules/legacy-import/rollback.service.js");
  const scope = { tenantId: "org", importBatchId: "batch", rollbackId: "return" };
  const t0 = "2027-01-01T03:42:15.271Z";
  const payment = {
    kind: "payment", sourceRef: "internal-ref-1", occurredAt: t0,
    confirmed: true, cents: 500, decision: "KEEP_ERP_CONFIRMED",
  } as const;
  const fiscal = { ...payment, kind: "fiscal", sourceRef: "internal-ref-2", cents: 0 } as const;
  const custody = {
    ...payment, kind: "custody", sourceRef: "internal-ref-3", cents: 0,
    decision: "REENTER_OLD", occurredAt: "2027-01-01T03:42:15.270Z",
  } as const;
  const plan = planAfterOpenCapture(scope, t0, [payment, custody, fiscal]);
  assert.equal(plan.facts.length, 2);
  assert.equal(plan.financeRequired, true);
  assert.equal(plan.totalCents, 500);
  assert.ok(plan.facts.every(({ decision }) => decision === "KEEP_ERP_CONFIRMED"));
  assert.ok(!JSON.stringify(plan).includes("internal-ref-"));
  assert.equal(planAfterOpenCapture(scope, t0, [fiscal, payment]).captureDigest, plan.captureDigest);
  assert.throws(() => planAfterOpenCapture(scope, t0, [{ ...payment, decision: "REENTER_OLD" }]),
    { reason: "legacy_rollback_confirmed_effect_replay" });
});

test("T-15 · a captura recusa T0 sem fuso explícito", async () => {
  const { planAfterOpenCapture } = await import("../src/modules/legacy-import/rollback.service.js");
  const scope = { tenantId: "org", importBatchId: "batch", rollbackId: "return" };
  assert.throws(() => planAfterOpenCapture(scope, "2027-01-01T03:42:15", []), { reason: "legacy_rollback_capture_invalid" });
});

test("CA-2912-07 · captura aguarda dreno, revalida Financeiro e finaliza só sua própria conciliação", async () => {
  const { executeAfterOpenRollback } = await import("../src/modules/legacy-import/rollback.service.js");
  const { reconcileLegacySnapshot } = await import("../src/modules/legacy-import/reconciliation.engine.js");
  type Ports = import("../src/modules/legacy-import/rollback.service.js").AfterOpenRollbackPorts;
  const scope = { tenantId: "org", importBatchId: "11111111-1111-4111-8111-111111111111", rollbackId: "return" };
  const t0 = "2027-01-01T03:42:15.271Z";
  const state = { mode: "OPEN", phase: "AFTER_OPEN", batchId: scope.importBatchId, t0 };
  const events = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED"].map((eventType) =>
    ({ ...scope, eventType, metadata: {} as Record<string, unknown>, sourceOccurredAt: new Date("2027-01-01T04:00Z") }));
  const observed: string[] = [];
  let drained = false;
  let finance = false;
  let correctCapture = false;
  let reportReady = true;
  let alteredReport = false;
  const reconciliation = reconcileLegacySnapshot({
    batchId: scope.importBatchId,
    tables: [{ sourceTable: "synthetic", sourceKeys: ["fact_1"], preservedKeys: ["fact_1"], heldKeys: [], structureOnlyKeys: [] }],
    money: [], fiscal: [], media: [],
    parity: [{ reportCode: "synthetic_count", sourceCents: "500", targetCents: "500" }],
  });
  let verifiedDestination = false;
  const ports: Ports = {
    state, events,
    async revalidateApprovals(financialRequired) {
      observed.push(financialRequired ? "finance" : "group");
      return !financialRequired || finance;
    },
    async verifyDrain(frozenAt) {
      assert.equal(frozenAt.toISOString(), "2027-01-01T04:00:00.000Z");
      return drained;
    },
    async readFacts(boundary) {
      assert.equal(boundary, t0);
      observed.push("capture");
      return [
        { kind: "payment", sourceRef: "internal-payment", occurredAt: t0, confirmed: true, cents: 500, decision: "KEEP_ERP_CONFIRMED" },
        { kind: "fiscal", sourceRef: "internal-invoice", occurredAt: t0, confirmed: true, cents: 0, decision: "KEEP_ERP_CONFIRMED" },
      ];
    },
    async verifyReentry() { return verifiedDestination; },
    async readReconciliation(capture) {
      const measurement = { count: 6, digest: "e".repeat(64) };
      return {
        ...scope, captureDigest: correctCapture ? capture.captureDigest : "f".repeat(64),
        reportRef: "reconciliation_1", measuredAt: new Date("2027-01-01T05:00Z"),
        report: {
          ...reconciliation,
          status: reportReady ? "ready" : "blocked",
          parity: alteredReport ? [{ ...reconciliation.parity[0]!, targetCents: "700" }] : reconciliation.parity,
        },
        reactivation: { before: measurement, after: measurement },
      };
    },
    async freezeWrites() { state.mode = "FROZEN_FOR_ROLLBACK"; },
    async append(writes) {
      events.push(...writes.map((write) => ({ ...scope, ...write, sourceOccurredAt: new Date("2027-01-01T04:00Z") })));
    },
  };
  await executeAfterOpenRollback(ports, scope, { eventType: "WRITES_FROZEN" });
  assert.deepEqual([state.mode, state.phase, events.at(-1)?.eventType], ["FROZEN_FOR_ROLLBACK", "AFTER_OPEN", "WRITES_FROZEN"]);
  const capture = { eventType: "EVENTS_CAPTURED" } as const;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, capture), { reason: "legacy_rollback_drain_pending" });
  assert.deepEqual(observed, ["group"]);
  drained = true;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, capture), { reason: "legacy_rollback_finance_pending" });
  assert.equal(events.at(-1)?.eventType, "WRITES_FROZEN");
  assert.deepEqual(observed, ["group", "capture", "group"]);
  finance = true;
  events.push({ ...scope, eventType: "FINANCE_APPROVED", metadata: {}, sourceOccurredAt: new Date("2027-01-01T04:03Z") });
  await executeAfterOpenRollback(ports, scope, capture);
  const [first, second] = events.filter(({ eventType }) => eventType === "REENTRY_PENDING");
  assert.ok(first && second);
  const confirm = { eventType: "REENTRY_CONFIRMED", factRef: String(first.metadata.factRef), destinationRef: "erp_1" } as const;
  const finalize = { eventType: "FINALIZED" } as const;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, finalize), { reason: "legacy_rollback_invalid_transition" });
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, confirm), { reason: "legacy_rollback_not_approved" });
  verifiedDestination = true;
  await executeAfterOpenRollback(ports, scope, confirm);
  correctCapture = true;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, finalize), { reason: "legacy_rollback_invalid_transition" });
  await executeAfterOpenRollback(ports, scope, {
    ...confirm, factRef: String(second.metadata.factRef), destinationRef: "erp_2",
  });
  correctCapture = false;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, finalize), { reason: "legacy_rollback_reconciliation_pending" });
  assert.equal(events.at(-1)?.eventType, "REENTRY_CONFIRMED");
  correctCapture = true;
  reportReady = false;
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, finalize), { reason: "legacy_rollback_reconciliation_pending" });
  reportReady = true;
  alteredReport = true;
  const eventsBeforeTamperedReport = [...events];
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, finalize), { reason: "legacy_rollback_reconciliation_pending" });
  assert.deepEqual(events, eventsBeforeTamperedReport);
  alteredReport = false;
  await executeAfterOpenRollback(ports, scope, finalize);
  assert.deepEqual(events.slice(-2).map(({ eventType }) => eventType), ["RECONCILED", "FINALIZED"]);
});

test("T-19 · envio sem confirmação datada bloqueia e o limite inclusivo usa o horário de confirmação", async () => {
  const { planAfterOpenCapture } = await import("../src/modules/legacy-import/rollback.service.js");
  const scope = { tenantId: "org", importBatchId: "batch", rollbackId: "rollback" };
  const t0 = "2027-01-01T03:42:15.000Z";
  const candidate = {
    kind: "dispatch", sourceRef: "outbox1", occurredAt: "2027-01-01T03:41:00.000Z",
    confirmed: true, cents: 0, decision: "KEEP_ERP_CONFIRMED",
  } as const;
  assert.throws(() => planAfterOpenCapture(scope, t0, [{ ...candidate, confirmedAt: null }]),
    { reason: "legacy_rollback_dispatch_time_unknown" });
  assert.equal(planAfterOpenCapture(scope, t0, [{ ...candidate, confirmedAt: t0 }]).facts.length, 1);
  assert.equal(planAfterOpenCapture(scope, t0, [{
    ...candidate, occurredAt: t0, confirmedAt: "2027-01-01T03:42:14.999Z",
  }]).facts.length, 0);
  assert.equal(planAfterOpenCapture(scope, t0, [{ ...candidate, confirmed: false }]).facts.length, 0);
});

test("CA-2912-07 · carimbo financeiro posterior conserva o estado congelado", async () => {
  const { foldRollbackState } = await import("../src/modules/legacy-import/rollback.service.js");
  const events = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "WRITES_FROZEN", "FINANCE_APPROVED"]
    .map((eventType) => ({ eventType }));
  assert.equal(foldRollbackState("AFTER_OPEN", events).status, "WRITES_FROZEN");
  assert.throws(() => foldRollbackState("BEFORE_OPEN", events), /legacy_rollback_invalid_transition/);
});

test("CA-2912-07 · fato fiscal na conciliação mantém a volta congelada até Financeiro", async () => {
  const { executeAfterOpenRollback } = await import("../src/modules/legacy-import/rollback.service.js");
  const { reconcileLegacySnapshot } = await import("../src/modules/legacy-import/reconciliation.engine.js");
  type Ports = import("../src/modules/legacy-import/rollback.service.js").AfterOpenRollbackPorts;
  const scope = { tenantId: "org", importBatchId: "11111111-1111-4111-8111-111111111111", rollbackId: "return" };
  const t0 = "2027-01-01T03:42:15.000Z";
  const frozenAt = new Date("2027-01-01T04:00:00.000Z");
  const capturedAt = new Date("2027-01-01T04:05:00.000Z");
  const state = { mode: "FROZEN_FOR_ROLLBACK", phase: "AFTER_OPEN", batchId: scope.importBatchId, t0 };
  const events = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "WRITES_FROZEN"].map((eventType) => ({
    ...scope, eventType, metadata: {} as Record<string, unknown>, sourceOccurredAt: frozenAt,
  }));
  const report = reconcileLegacySnapshot({
    batchId: scope.importBatchId, tables: [], money: [], media: [], parity: [],
    fiscal: [{ documentKey: "fixture_invoice", type: "NFS-e", series: "A", status: "CONFIRMED", sourceCount: 1, targetCount: 1 }],
  });
  assert.equal(report.status, "ready");
  let financeValid = false;
  const ports: Ports = {
    state, events,
    async revalidateApprovals(finance) { return !finance || financeValid; },
    async verifyDrain() { return true; },
    async readFacts() { return []; },
    async verifyReentry() { return false; },
    async readReconciliation(capture) {
      const measurement = { count: 0, digest: "e".repeat(64) };
      return { ...scope, captureDigest: capture.captureDigest, reportRef: "report",
        measuredAt: new Date("2027-01-01T04:06:00Z"), report, reactivation: { before: measurement, after: measurement } };
    },
    async freezeWrites() { throw new Error("unexpected_freeze"); },
    async append(writes) {
      events.push(...writes.map((write) => ({ ...scope, ...write, sourceOccurredAt: capturedAt })));
    },
  };
  await executeAfterOpenRollback(ports, scope, { eventType: "EVENTS_CAPTURED" });
  await assert.rejects(() => executeAfterOpenRollback(ports, scope, { eventType: "FINALIZED" }),
    { reason: "legacy_rollback_finance_pending" });
  assert.deepEqual([events.at(-1)?.eventType, state.mode], ["EVENTS_CAPTURED", "FROZEN_FOR_ROLLBACK"]);
  events.push({ ...scope, eventType: "FINANCE_APPROVED", metadata: {}, sourceOccurredAt: capturedAt });
  financeValid = true;
  await executeAfterOpenRollback(ports, scope, { eventType: "FINALIZED" });
  assert.deepEqual(events.slice(-3).map(({ eventType }) => eventType), ["FINANCE_APPROVED", "RECONCILED", "FINALIZED"]);
});
