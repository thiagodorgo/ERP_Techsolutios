import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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

test("T-10B-11 · comando recusa --execute em desenvolvimento e CI", () => {
  const cli = fileURLToPath(new URL("../scripts/legacy-import/cutover.ts", import.meta.url));
  for (const ci of ["false", "true"]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", cli, "--execute"], {
      encoding: "utf8", timeout: 30_000, env: { ...process.env, CI: ci, CORE_SAAS_PERSISTENCE: "memory" },
    });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /cutover_execute_unavailable/);
  }
});

test("T-10B-10: dry-run lê o pacote no executor do corte e rejeita manifesto divergente", async () => {
  const snapshot = new Uint8Array([1, 2]);
  const manifest = new Uint8Array([3, 4]);
  const approved = {
    ...identity,
    snapshot_sha256: createHash("sha256").update(snapshot).digest("hex"),
    manifest_sha256: createHash("sha256").update(manifest).digest("hex"),
  };
  const base = observation();
  const state: CutoverStateObservation = {
    phase: { ...base.phase, identity: approved },
    t0: { ...base.t0, identity: approved },
    writeLock: { ...base.writeLock, identity: approved },
    rehearsal: { ...base.rehearsal, identity: approved },
  };
  const request = { ...input, identity: approved };
  const source = { readUnderLock: async () => state };
  const run = (files: Uint8Array, owner = approved, snapshotBytes = snapshot) => runCutoverDryRun(source, request, {
    async readOrigins(unit, tenant, expected, stage) {
      assert.equal(unit, unitOfWork);
      assert.equal(tenant, request.tenantId);
      assert.equal(expected, approved);
      assert.equal(stage, request.stage);
      return {
        identity: owner,
        snapshotFiles: { identity: owner, content: { ...owner, snapshot: snapshotBytes, manifest: files } },
        rehearsalTimings: { identity: owner, content: { ...base.rehearsal.content, agreed_window_ms: 0 } },
      };
    },
  });

  const correct = await run(manifest);
  assert.equal(correct.report.gates.gate_02.passed, true);
  assert.equal(correct.report.gates.gate_14.passed, true);
  assert.equal(correct.report.status, "blocked");
  const wrong = await run(new Uint8Array([4, 3]));
  assert.deepEqual(wrong.report.gates.gate_02, { passed: false, reason: "final_snapshot_manifest_and_versions_invalid" });
  const wrongSnapshot = await run(manifest, approved, new Uint8Array([2, 1]));
  assert.deepEqual(wrongSnapshot.report.gates.gate_02, { passed: false, reason: "final_snapshot_manifest_and_versions_invalid" });

  const other = await run(manifest, { ...approved, batch_ref: "other-batch" });
  assert.ok(other.report.blockers.includes("cutover_origins_identity_mismatch"));
  assert.equal(other.report.gates.gate_02.passed, false);

  let reads = 0;
  const locked = await runCutoverDryRun({ readUnderLock: async () => ({ ...state, writeLock: undefined }) }, request, {
    async readOrigins() { reads++; return undefined; },
  });
  assert.equal(locked.reason, "write_lock_missing");
  assert.equal(reads, 0);
});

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
test("T-2912-05 medição de outra execução não habilita a abertura", async () => {
  const state = observation("other-run");
  const verify = (execution_ref: string) => runCutoverDryRun({ readUnderLock: async () => state },
    { ...input, stage: "opening" }, {
      async readOrigins() {
        return {
          identity,
          acceptanceRehearsal: { identity, content: {
            kind: "acceptance", started_at_utc: "2026-12-22T03:00:00.000Z", evaluated_at_utc: "2026-12-22T04:00:00.000Z",
            first_rehearsal: { execution_ref: "first-run" }, second_rehearsal: { execution_ref }, receipts: [],
          } },
        };
      },
    });
  const mismatch = await verify("approved-run");
  assert.equal(mismatch.report.status, "blocked");
  assert.equal(mismatch.report.gates.gate_14.passed, false);
  assert.ok(mismatch.report.blockers.includes("rehearsal_measurement_execution_mismatch"));
  const matching = await verify("other-run");
  assert.equal(matching.report.gates.gate_14.passed, true);
  assert.equal(matching.report.status, "blocked");
});

test("opening requires an explicit financial clearance for the locked scope", async () => {
  const source = { readUnderLock: async () => observation() };
  const request = { ...input, stage: "opening" as const };
  const reason = "financial_gate_blocked";
  const absent = await runCutoverDryRun(source, request);
  assert.ok(absent.report.blockers.includes(reason));
  for (const result of [undefined, { overall: "unknown", blockers: [] },
    { overall: "ready", blockers: ["pending"] }, { overall: "blocked", blockers: [] },
    { overall: "ready", blockers: [] }]) {
    let called = false;
    const { report } = await runCutoverDryRun(source, request, undefined, async scope => {
      called = true;
      assert.equal(scope.tenantId, input.tenantId);
      assert.deepEqual(scope.identity, identity);
      assert.equal(scope.unitOfWork, unitOfWork);
      return result;
    });
    assert.ok(called);
    assert.equal(report.blockers.includes(reason), result?.overall !== "ready" || !!result.blockers.length);
    assert.equal(report.status, "blocked");
  }
});
