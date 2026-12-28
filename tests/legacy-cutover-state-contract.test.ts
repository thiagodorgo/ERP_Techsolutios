import assert from "node:assert/strict";
import { test } from "node:test";

import type { CutoverIdentity } from "../src/modules/legacy-import/cutover-origins.js";
import type { CutoverStateObservation, CutoverStatePort } from "../src/modules/legacy-import/cutover-state.port.js";
import { runCutoverDryRun } from "../src/modules/legacy-import/cutover.service.js";

const identity: CutoverIdentity = {
  batch_ref: "batch-a",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const otherBatch = { ...identity, batch_ref: "batch-b" };
const t0 = "2027-01-01T03:42:15.271Z";

function observation(execution_ref = "rehearsal-a", phase_durations_ms: readonly number[] = [32, 68]): Required<CutoverStateObservation> {
  return {
    phase: { identity, content: "AFTER_OPEN" },
    t0: { identity, content: t0 },
    writeLock: { identity, content: { held: true } },
    rehearsal: { identity, content: { execution_ref, phase_durations_ms, tests_and_acceptance_ms: 10, agreed_window_ms: 500 } },
  };
}

const unitOfWork = { name: "caller-unit" };
const input = { unitOfWork, tenantId: "org-a", identity, expectedPhase: "AFTER_OPEN", stage: "T0" } as const;

async function dryRun(state: CutoverStateObservation) {
  const source: CutoverStatePort<typeof unitOfWork> = {
    async readUnderLock(unit, tenantId) {
      assert.equal(unit, unitOfWork);
      assert.equal(tenantId, "org-a");
      return state;
    },
  };
  return runCutoverDryRun(source, input);
}

const evidence = [
  ["phase", "phase"],
  ["t0", "t0"],
  ["writeLock", "write_lock"],
  ["rehearsal", "rehearsal_measurement"],
] as const;

for (const [field, reason] of evidence) {
  const criterion = field === "rehearsal" ? "T-2812-3" : "T-2812-1";
  test(`${criterion} blocks missing ${field}`, async () => {
    const { [field]: unused, ...incomplete } = observation();
    const result = await dryRun(incomplete);
    assert.equal(result.status, "blocked");
    assert.equal(result.reason, `${reason}_missing`);
  });

  test(`${criterion} blocks ${field} from another batch`, async () => {
    const state = observation();
    const result = await dryRun({ ...state, [field]: { ...state[field], identity: otherBatch } });
    assert.equal(result.status, "blocked");
    assert.equal(result.reason, `${reason}_identity_mismatch`);
  });
}

test("T-2812-1 checks versions and the phase observed under the lock", async () => {
  const state = observation();
  const wrongVersion = { ...identity, transformer_version: "v3" };
  const wrongIdentity = await dryRun({ ...state, t0: { ...state.t0, identity: wrongVersion } });
  assert.equal(wrongIdentity.reason, "t0_identity_mismatch");

  const wrongPhase = await dryRun({ ...state, phase: { identity, content: "BEFORE_OPEN" } });
  assert.equal(wrongPhase.reason, "phase_mismatch");
});

test("T-2812-1 rejects an invalid source instant and a released lock", async () => {
  const state = observation();
  assert.equal((await dryRun({ ...state, t0: { identity, content: "2027-01-01" } })).reason, "t0_invalid");
  assert.equal((await dryRun({ ...state, writeLock: { identity, content: { held: false } } })).reason, "write_lock_not_held");
});

test("T-2812-3 preserves each execution and its measured RTO in dry-run", async () => {
  const first = await dryRun(observation("rehearsal-a", [32, 68]));
  const second = await dryRun(observation("rehearsal-b", [77, 120]));
  assert.equal(first.status, "measured");
  assert.equal(second.status, "measured");
  if (first.status !== "measured" || second.status !== "measured") return;

  assert.equal(first.state.t0.content, t0);
  assert.equal(first.state.phase.content, "AFTER_OPEN");
  assert.equal(first.state.rehearsal.content.execution_ref, "rehearsal-a");
  assert.equal(second.state.rehearsal.content.execution_ref, "rehearsal-b");
  assert.deepEqual(first.state.rehearsal.content.phase_durations_ms, [32, 68]);
  assert.deepEqual(second.state.rehearsal.content.phase_durations_ms, [77, 120]);
  assert.equal(first.rtoMs, 100);
  assert.equal(second.rtoMs, 197);
  assert.equal(first.report.gates.gate_14.passed, true);
  assert.equal(second.report.gates.gate_14.passed, true);
  assert.deepEqual(first.report.gates.gate_12, { passed: false, reason: "m14_11_rollback_receipts_missing" });
  assert.equal(first.report.status, "blocked");
  assert.equal(second.report.status, "blocked");
});

test("T-2812-3 blocks an execution with no phase durations", async () => {
  const result = await dryRun(observation("rehearsal-a", []));
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "rehearsal_measurement_invalid");
});
