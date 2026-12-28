import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createCutoverReadinessVerifier, validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import type { CutoverIdentity } from "../src/modules/legacy-import/cutover-origins.js";

const identity: CutoverIdentity = {
  batch_ref: "batch-1",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "2",
  transformer_version: "1",
};

const modes = ["pre_open", "post_open"] as const;

function makeRollbackProof(mode: (typeof modes)[number], contractVersion = identity.contract_version) {
  const payload = {
    mode,
    status: "passed",
    batch_ref: identity.batch_ref,
    snapshot_sha256: identity.snapshot_sha256,
    approved_head: identity.approved_head,
    contract_version: contractVersion,
    started_at: "2026-12-22T03:00:00.000Z",
    finished_at: "2026-12-22T03:01:00.000Z",
    source_frozen: true,
    other_organizations_unchanged: true,
    captured_new_events: "0",
    replayed_new_events: "0",
    missing_events: "0",
    money_duplicates: "0",
    fiscal_duplicates: "0",
    business_data_loss: "0",
  };
  return {
    ...payload,
    integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
}

function verifyRollbackReceipts(content: readonly ReturnType<typeof makeRollbackProof>[]) {
  const verify = createCutoverReadinessVerifier(async () => ({
    identity,
    rollbackReceipts: { identity, content },
  }));
  return verify({ stage: "T-7" });
}

test("T-10A-10 aceita os dois recibos na versão do contrato da virada", async () => {
  const report = await verifyRollbackReceipts(modes.map((mode) => makeRollbackProof(mode)));
  assert.equal(report.gates.gate_12.passed, true);
});

for (const divergentMode of modes) {
  test(`T-10A-10 bloqueia recibo ${divergentMode} íntegro de outra versão do contrato`, async () => {
    const divergent = makeRollbackProof(divergentMode, "1");
    assert.equal(validateRollbackProof(divergent, divergentMode).status, "passed");

    const report = await verifyRollbackReceipts(modes.map((mode) => (
      mode === divergentMode ? divergent : makeRollbackProof(mode)
    )));
    assert.deepEqual(report.gates.gate_12, { passed: false, reason: "m14_11_rollback_receipts_invalid" });
    assert.ok(report.blockers.includes("m14_11_rollback_receipts_invalid"));
  });
}
