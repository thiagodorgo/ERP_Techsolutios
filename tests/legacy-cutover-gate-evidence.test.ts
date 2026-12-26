import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { validateCutoverReadiness } from "../src/modules/legacy-import/cutover-gates.js";

const receiptPayload = { module: "M01", contract_version: "1", test_run: "ci-test", ci_run: "ci-run", source_count: "1", target_count: "1", held_count: "0", structure_only_count: "0", money_difference_cents: "0", blocking_issues: 0, decision_refs: ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2", "D-DONO-0712-M14-MIDIA-PRAZO"], capability_id: "M01", kind: "acceptance", status: "passed", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), transformer_version: "v1", head_reachable: true, current: true };
const makeReceipt = (payload: typeof receiptPayload) => ({ ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") });
const fullReceipts = Array.from({ length: 13 }, (_, i) => { const id = `M${String(i + 1).padStart(2, "0")}`; return makeReceipt({ ...receiptPayload, module: id, capability_id: id }); });
const validReadiness = {
  evaluated_at_utc: "2027-01-01T00:00:00.000Z", acceptance_at_utc: "2026-12-22T03:00:00.000Z", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), transformer_version: "v1",
  receipts: fullReceipts,
  administrative_record: { accepted: true, responsible_ref: "admin-1", at_utc: "2026-12-22T03:00:00.000Z" },
  expected_areas: ["operations", "finance"], area_approvals: [{ area: "operations", accepted: true, responsible_ref: "area-1", at_utc: "2026-12-22T03:00:00.000Z" }, { area: "finance", accepted: true, responsible_ref: "area-2", at_utc: "2026-12-22T03:00:00.000Z" }],
  source_frozen: true, snapshot_matches: true, manifest_matches: true, versions_match: true,
  money_difference_cents: "0", fiscal_difference_count: "0", source_count: "100", target_count: "90", held_count: "8", structure_only_count: "2",
  indispensable_media_pending: 0, optional_media_pending: 0, non_blocking_issues: 0, optional_media_accepted: true, blocking_issues: 0, approved_flow_count: 89,
  batch_ref: "batch-1", rollback_proofs: [makeRollbackProof("pre_open"), makeRollbackProof("post_open")],
  t5_accepted: true, t7_accepted: true, restore_passed: true, pre_open_passed: true, post_open_passed: true,
  acceptance_rehearsal: true, phase_durations_ms: [100, 201], tests_and_acceptance_ms: 40, proposed_window_ms: 342, area_approvals_complete: true, administrative_approval: true,
  old_key_rotated: true, public_evidence_safe: true, external_effects: 0,
};


function makeRollbackProof(mode: "pre_open" | "post_open", changes: Record<string, unknown> = {}) {
  const payload = { contract_version: "1", mode, batch_ref: "batch-1", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), started_at: "2026-12-22T03:00:00.000Z", finished_at: "2026-12-22T03:01:00.000Z", status: "passed", source_frozen: true, other_organizations_unchanged: true, captured_new_events: "2", replayed_new_events: "2", missing_events: "0", money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0", ...changes };
  return { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
}


test("T-10A-01: indicadores sem provas hasheadas não concedem prontidão", () => {
  const result = validateCutoverReadiness(validReadiness);
  assert.equal(result.status, "blocked");
  assert.ok(result.blockers.includes("gate_evidence"));
});


test("T-10A-01: exige prova íntegra e vinculada para cada gate", () => {
  const proofs = Object.fromEntries(Array.from({ length: 18 }, (_, i) => {
    const gate = `gate_${String(i + 1).padStart(2, "0")}`;
    const payload = { gate, status: "passed", snapshot_sha256: validReadiness.snapshot_sha256, approved_head: validReadiness.approved_head, evidence_ref: `proof-${gate}` };
    return [gate, { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") }];
  }));
  assert.equal(validateCutoverReadiness({ ...validReadiness, gate_evidence: proofs }).status, "ready");
  for (const key of Object.keys(proofs)) {
    const missing = { ...proofs }; delete missing[key];
    assert.ok(validateCutoverReadiness({ ...validReadiness, gate_evidence: missing }).blockers.includes("gate_evidence"), key);
    const changed = { ...proofs, [key]: { ...proofs[key], evidence_ref: "changed" } };
    assert.ok(validateCutoverReadiness({ ...validReadiness, gate_evidence: changed }).blockers.includes("gate_evidence"), key);
    const swapped = { ...proofs, [key]: proofs[key === "gate_01" ? "gate_02" : "gate_01"] };
    assert.ok(validateCutoverReadiness({ ...validReadiness, gate_evidence: swapped }).blockers.includes("gate_evidence"), key);
  }
});

test("T-10A-01: até os dezoito hashes fabricados pelo chamador deixam a prontidão bloqueada", () => {
  const proofs = Object.fromEntries(Array.from({ length: 18 }, (_, i) => {
    const gate = `gate_${String(i + 1).padStart(2, "0")}`;
    const payload = { gate, status: "passed", snapshot_sha256: validReadiness.snapshot_sha256, approved_head: validReadiness.approved_head, evidence_ref: `proof-${gate}` };
    return [gate, { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") }];
  }));
  assert.equal(validateCutoverReadiness({ ...validReadiness, gate_evidence: proofs }).status, "blocked");
});
