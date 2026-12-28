import assert from "node:assert/strict";
import test from "node:test";

import { prismaCutoverStateRepository } from "../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { readCutoverState, runCutoverDryRun } from "../src/modules/legacy-import/cutover.service.js";

const tenantId = "6daaee75-74d7-4c81-84a4-a084030c6953";
const identity = {
  batch_ref: "rehearsal-batch-a",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const measurement = {
  execution_ref: "execution-a",
  phase_durations_ms: [32, 68],
  tests_and_acceptance_ms: 10,
  agreed_window_ms: 500,
};
const row = {
  ...identity,
  phase: "BEFORE_OPEN",
  t0: "2027-01-01T03:42:15.271Z",
  rehearsal_measurement: measurement,
};

function inputWithRows(rows: readonly unknown[]) {
  const calls: { sql: string; parameters: unknown[] }[] = [];
  const unitOfWork = {
    async $queryRaw<T>(query: TemplateStringsArray, ...parameters: unknown[]): Promise<T> {
      calls.push({ sql: query.join("?").replace(/\s+/g, " ").trim(), parameters });
      return rows as T;
    },
  };
  const input = { unitOfWork, tenantId, identity, expectedPhase: "BEFORE_OPEN", stage: "T0" } as const;
  return { input, calls };
}

test("T-10B-EST-MEM: row absence and unconfirmed T0 block the real dry-run", async () => {
  const scenarios = [
    { rows: [], reason: "phase_missing" },
    { rows: [{ ...row, t0: null }], reason: "t0_missing" },
    { rows: [{ ...row, t0: "2027-02-30T03:42:15.271Z" }], reason: "t0_invalid" },
  ];
  for (const { rows, reason } of scenarios) {
    const { input, calls } = inputWithRows(rows);
    const result = await runCutoverDryRun(prismaCutoverStateRepository, input);
    assert.equal(result.status, "blocked");
    assert.equal(result.reason, reason);
    assert.equal(result.report.status, "blocked");
    assert.ok(result.report.blockers.includes(reason));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].parameters, [tenantId]);
    assert.match(calls[0].sql, /WHERE tenant_id = \?::uuid AND is_current FOR UPDATE$/);
  }
});

test("T-10B-EST-MEM: evidence from another batch or version keeps its origin", async () => {
  const foreignRows = [
    { ...row, batch_ref: "rehearsal-batch-b" },
    { ...row, snapshot_sha256: "d".repeat(64) },
    { ...row, manifest_sha256: "d".repeat(64) },
    { ...row, approved_head: "d".repeat(40) },
    { ...row, contract_version: "v3" },
    { ...row, transformer_version: "v3" },
  ];
  for (const foreign of foreignRows) {
    const { input } = inputWithRows([foreign]);
    const result = await readCutoverState(prismaCutoverStateRepository, input);
    assert.deepEqual(result, { status: "blocked", reason: "phase_identity_mismatch" });
  }
});

test("T-10B-EST-MEM: complete persisted evidence remains blocked without a writer lock", async () => {
  const { input } = inputWithRows([row]);
  assert.deepEqual(await prismaCutoverStateRepository.readUnderLock(input.unitOfWork, tenantId), {
    phase: { identity, content: "BEFORE_OPEN" },
    t0: { identity, content: row.t0 },
    rehearsal: { identity, content: measurement },
  });
  const result = await readCutoverState(prismaCutoverStateRepository, input);
  assert.deepEqual(result, { status: "blocked", reason: "write_lock_missing" });
});

test("T-10B-EST-MEM: missing measurement is preserved and a read failure blocks", async () => {
  const { input } = inputWithRows([{ ...row, rehearsal_measurement: null }]);
  assert.equal((await prismaCutoverStateRepository.readUnderLock(input.unitOfWork, tenantId))?.rehearsal, undefined);
  const unitOfWork = {
    async $queryRaw(): Promise<never> {
      throw new Error("fixture read failure");
    },
  };
  const result = await readCutoverState(prismaCutoverStateRepository, { ...input, unitOfWork });
  assert.deepEqual(result, { status: "blocked", reason: "cutover_state_read_failed" });
});
