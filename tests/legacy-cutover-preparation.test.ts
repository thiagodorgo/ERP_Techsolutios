import assert from "node:assert/strict";
import test from "node:test";
import * as admission from "../src/modules/legacy-import/cutover-admission.js";

test("preparação exige prazo superior ao maior tempo de vida e prova de posse anterior", () => {
  const evidence = {
    mode: "PREPARING", preparedAtMs: 10, nowMs: 110, maximumLifetimeMs: 100,
    previousJobs: 0, previousDispatches: 0,
  };
  const check = admission.freezeBlocker;
  assert.equal(check(evidence), "cutover_preparation_pending");
  assert.equal(check({ ...evidence, nowMs: 111 }), undefined);
  for (const key of ["previousJobs", "previousDispatches"] as const) {
    assert.equal(check({ ...evidence, nowMs: 111, [key]: 1 }), "cutover_previous_work_pending");
    assert.equal(check({ ...evidence, nowMs: 111, [key]: undefined }), "cutover_previous_work_unverified");
  }
  assert.equal(check({ ...evidence, maximumLifetimeMs: undefined }), "cutover_lifetime_unverified");
  assert.equal(check({ ...evidence, mode: "PRE_FREEZE" }), "cutover_not_preparing");
});

test("admissão presa é apontada para conferência, sem baixar a contagem", () => {
  const rows = [
    { id: "unknown", edge: "dispatch" as const, admittedAtMs: 10 },
    { id: "recent", edge: "http" as const, admittedAtMs: 11 },
  ];
  assert.deepEqual(admission.stuckCutoverWork(rows, 111, 100), [rows[0]]);
  assert.equal(rows.length, 2);
  assert.throws(() => admission.stuckCutoverWork(rows, 111, undefined), /cutover_lifetime_unverified/);
});
