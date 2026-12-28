import assert from "node:assert/strict";
import { test } from "node:test";

import type { CutoverIdentity } from "../src/modules/legacy-import/cutover-origins.js";
import type { CutoverStateObservation } from "../src/modules/legacy-import/cutover-state.port.js";
import { readReturnRequirements, runCutoverDryRun } from "../src/modules/legacy-import/cutover.service.js";

const identity: CutoverIdentity = {
  batch_ref: "batch-a",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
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

test("T-10B-RET: retorno pré-abertura independe de medição, abertura exige medição", async () => {
  const { rehearsal, ...rest } = observation();
  const state: CutoverStateObservation = { ...rest, phase: { identity, content: "BEFORE_OPEN" } };
  const source = { readUnderLock: async () => state };
  const request = { ...input, expectedPhase: "BEFORE_OPEN" } as const;
  const requirements = await readReturnRequirements(source, request);
  assert.equal(requirements.status, "ready");
  const dry = await runCutoverDryRun(source, request);
  assert.equal(dry.reason, "rehearsal_measurement_missing");
  assert.ok(dry.report.blockers.includes("rehearsal_measurement_missing"));
  for (const field of ["phase", "t0", "writeLock"] as const) {
    const incomplete = { ...state, [field]: undefined };
    const result = await readReturnRequirements({ readUnderLock: async () => incomplete }, request);
    assert.equal(result.reason, ({ phase: "phase_missing", t0: "t0_missing", writeLock: "write_lock_missing" } as const)[field]);
  }
  assert.equal((await readReturnRequirements({ readUnderLock: async () => ({
    ...state, writeLock: { identity, content: { held: false } },
  }) }, request)).reason, "write_lock_not_held");
  assert.equal((await readReturnRequirements({ readUnderLock: async () => ({
    ...state, t0: { identity, content: "invalid" },
  }) }, request)).reason, "t0_invalid");
  const measured = await runCutoverDryRun({ readUnderLock: async () => ({ ...state, rehearsal }) }, request);
  assert.equal(measured.status, "measured");
});
