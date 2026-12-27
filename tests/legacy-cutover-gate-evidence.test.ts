import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createCutoverReadinessVerifier, validateCutoverReadiness } from "../src/modules/legacy-import/cutover-gates.js";

const receiptPayload = { module: "M01", contract_version: "1", test_run: "ci-test", ci_run: "ci-run", source_count: "1", target_count: "1", held_count: "0", structure_only_count: "0", money_difference_cents: "0", blocking_issues: 0, decision_refs: ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2", "D-DONO-0712-M14-MIDIA-PRAZO"], capability_id: "M01", kind: "acceptance", status: "passed", snapshot_sha256: "a".repeat(64), approved_head: "b".repeat(40), transformer_version: "v1", head_reachable: true, current: true };
const makeReceipt = (payload: typeof receiptPayload) => ({ ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") });
const fullReceipts = Array.from({ length: 13 }, (_, i) => { const id = `M${String(i + 1).padStart(2, "0")}`; return makeReceipt({ ...receiptPayload, module: id, capability_id: id }); });
const validReadiness = {
  stage: "T-7",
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


test("T-10A-01: até os dezoito hashes fabricados pelo chamador deixam a prontidão bloqueada", () => {
  const proofs = Object.fromEntries(Array.from({ length: 18 }, (_, i) => {
    const gate = `gate_${String(i + 1).padStart(2, "0")}`;
    const payload = { gate, status: "passed", snapshot_sha256: validReadiness.snapshot_sha256, approved_head: validReadiness.approved_head, evidence_ref: `proof-${gate}` };
    return [gate, { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") }];
  }));
  for (const input of [validReadiness, { ...validReadiness, gate_evidence: proofs }]) {
    const result = validateCutoverReadiness(input);
    assert.equal(result.status, "blocked");
    assert.equal(result.blockers.length, 19);
    assert.equal(new Set(result.blockers).size, 19);
    assert.ok(result.blockers.includes("m10_parity_missing"));
    for (const id of Object.keys(proofs)) assert.deepEqual(Object.keys(result.gates[id as keyof typeof result.gates]), ["passed", "reason"], id);
  }
});

test("T-10A-01/06/07/08: relê e recalcula a reconciliação do lote na origem", async () => {
  const batch = "11111111-1111-4111-8111-111111111111";
  const identity = {
    batch_ref: batch, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1",
  };
  const amounts = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const reconciliation = {
    batchId: batch,
    tables: [{ sourceTable: "vehicles", sourceKeys: ["vehicle-1"], preservedKeys: ["vehicle-1"], heldKeys: [], structureOnlyKeys: [] }],
    money: [{ settlementKey: "settlement-1", recordClass: "production", group: { process: "process-1", account: "account-1", month: "2026-12", beneficiary: "beneficiary-1" }, source: amounts, target: { ...amounts } }],
    fiscal: [{ documentKey: "fiscal-1", type: "nfe", series: "1", status: "issued", sourceCount: 1, targetCount: 1 }],
    media: [], parity: [],
  };
  let reads = 0;
  const verify = createCutoverReadinessVerifier(async (stage) => {
    assert.equal(stage, "T-7");
    reads++;
    return { identity, reconciliation };
  });
  const request = { ...validReadiness, batch_ref: "caller-lot", evidence_ref: "caller-ref", money_difference_cents: "0" };
  const first = await verify(request);
  for (const id of ["gate_03", "gate_04", "gate_05"] as const) {
    assert.equal(first.gates[id].passed, true, id);
    assert.match((first.gates[id] as { evidence_sha256: string }).evidence_sha256, /^[a-f0-9]{64}$/);
  }
  reconciliation.money[0]!.target.paidCents = "1";
  reconciliation.fiscal[0]!.targetCount = 2;
  reconciliation.tables[0]!.preservedKeys = [];
  const second = await verify(request);
  assert.deepEqual(second.gates.gate_03, { passed: false, reason: "reconciliation_money_invalid" });
  assert.deepEqual(second.gates.gate_04, { passed: false, reason: "reconciliation_fiscal_invalid" });
  assert.deepEqual(second.gates.gate_05, { passed: false, reason: "reconciliation_row_partition_invalid" });
  assert.equal(reads, 2);
  assert.equal(second.status, "blocked");
});

const sourceIdentity = {
  batch_ref: "batch-1", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64), approved_head: "b".repeat(40),
  contract_version: "1", transformer_version: "v1",
};
const fromOrigin = <T,>(content: T) => ({ identity: sourceIdentity, content });

test("T-10A-09: exige os 89 fluxos do elenco nominal lido na origem", async () => {
  let inventory = Array.from({ length: 89 }, (_, i) => `flow-${i + 1}`);
  const passed = inventory.map((flow_id) => ({ flow_id, outcome: "passed" as const }));
  let results = passed.slice(0, 88);
  const verify = createCutoverReadinessVerifier(async () => ({
    identity: sourceIdentity, flowInventory: fromOrigin(inventory), flowResults: fromOrigin(results),
  }));
  const request = { stage: "T-7", approved_flow_count: 89, flowResults: passed };
  assert.deepEqual((await verify(request)).gates.gate_09, { passed: false, reason: "active_flow_inventory_and_results_invalid" });
  const fullInventory = inventory;
  inventory = fullInventory.slice(0, 88);
  assert.equal((await verify(request)).gates.gate_09.passed, false, "elenco com apenas 88 aprovados");
  inventory = fullInventory;
  results = passed;
  assert.equal((await verify(request)).gates.gate_09.passed, true);
  for (const wrong of [passed[0]!, { flow_id: "different-flow", outcome: "passed" as const }]) {
    results = [...passed.slice(0, 88), wrong];
    assert.equal((await verify(request)).gates.gate_09.passed, false);
  }
});

test("T-10A-10: T5, T7, restore e os dois recibos M14-11 têm origens independentes", async () => {
  const request = { stage: "T-7", t5_accepted: true, t7_accepted: true, restore_passed: true, rollback_proofs: validReadiness.rollback_proofs };
  const t5 = { screen: "T5" as const, response_status: 200, accepted_at_utc: "2026-12-22T03:00:00.000Z" };
  const t7 = { ...t5, screen: "T7" as const };
  const archive = new Uint8Array([3, 5]);
  const restoreCounts = { tenants: "1", users: "1", rls_policies: "2", tables: "3" };
  const drill = { restore_exit_code: 0, backup_bytes: archive, restored_from_bytes: archive.slice(), expected_counts: restoreCounts, restored_counts: { ...restoreCounts } };
  const pre = makeRollbackProof("pre_open");
  const post = makeRollbackProof("post_open");
  const verify = (screens?: (typeof t5 | typeof t7)[], restore?: typeof drill, proofs?: unknown[]) => createCutoverReadinessVerifier(async () => ({
    identity: sourceIdentity,
    screenAcceptance: screens && fromOrigin(screens), restoreDrill: restore && fromOrigin(restore), rollbackReceipts: proofs && fromOrigin(proofs),
  }))(request);
  const complete = await verify([t5, t7], drill, [pre, post]);
  for (const id of ["gate_10", "gate_11", "gate_12"] as const) {
    assert.equal(complete.gates[id].passed, true, id);
    assert.equal((await verify()).gates[id].passed, false, id);
  }
  assert.equal((await verify([t5], drill, [pre, post])).gates.gate_10.passed, false);
  assert.equal((await verify([t7], drill, [pre, post])).gates.gate_10.passed, false);
  assert.equal((await verify([t5, t7], { ...drill, restored_from_bytes: new Uint8Array([5, 3]) }, [pre, post])).gates.gate_11.passed, false);
  for (const proofs of [[pre], [post], [pre, pre], [pre, makeRollbackProof("post_open", { batch_ref: "other-lot" })]]) {
    assert.equal((await verify([t5, t7], drill, proofs)).gates.gate_12.passed, false);
  }
});

test("T-10A-11: confere a escala real de áreas e o consolidado posterior aos aceites", async () => {
  const request = { stage: "T-7", expected_areas: ["ops"], area_approvals_complete: true };
  const roster = [{ area: "ops", responsible_ref: "ops-1" }, { area: "finance", responsible_ref: "finance-1" }];
  const accepted = { accepted: true, at_utc: "2026-12-22T04:00:00.000Z" };
  const register = {
    evaluated_at_utc: "2026-12-22T05:00:00.000Z", area_approvals: roster.map((area) => ({ ...area, ...accepted })), administrator_ref: "admin-1",
    administrative_record: { ...accepted, responsible_ref: "admin-1" },
  };
  const verify = (approvals: typeof register) => createCutoverReadinessVerifier(async () => ({ identity: sourceIdentity, areaRoster: fromOrigin(roster), approvalRegister: fromOrigin(approvals) }))(request);
  assert.equal((await verify(register)).gates.gate_15.passed, true);
  assert.equal((await verify({ ...register, area_approvals: register.area_approvals.slice(0, 1) })).gates.gate_15.passed, false);
  assert.equal((await verify({ ...register, administrative_record: { ...register.administrative_record, at_utc: "2026-12-22T03:00:00.000Z" } })).gates.gate_15.passed, false);
  assert.equal((await verify({ ...register, administrative_record: { ...register.administrative_record, responsible_ref: "ops-1" } })).gates.gate_15.passed, false);
});


test("T-10A-08: manifesto confiável distingue mídia indispensável e pedidos formais", async () => {
  const indispensable = { reference_id: "required-photo", indispensable: true, status: "stored" as const };
  const optional = { reference_id: "optional-photo", indispensable: false, status: "missing" as const };
  const approval = { issue_id: "optional-photo", request_ref: "request-1", written: true, responsible_ref: "ops-1", deadline_utc: "2026-12-26T00:00:00.000Z" };
  const now = "2026-12-22T03:00:00.000Z";
  const verify = (status: "stored" | "missing" | "quarantine" | "scan_failed" | "pending_review", requests = [approval]) => (
    createCutoverReadinessVerifier(async () => ({
      identity: sourceIdentity,
      mediaManifest: fromOrigin([{ ...indispensable, status }, optional]),
      optionalMediaRequests: fromOrigin({ evaluated_at_utc: now, requests }),
    }))({ stage: "T-7", indispensable_media_pending: 0 })
  );
  const green = await verify("stored");
  assert.equal(green.gates.gate_06.passed, true);
  assert.equal(green.gates.gate_07.passed, true);
  for (const status of ["missing", "quarantine", "scan_failed", "pending_review"] as const) {
    assert.equal((await verify(status)).gates.gate_06.passed, false, status);
  }
  for (const requests of [[], [{ ...approval, request_ref: "" }], [{ ...approval, deadline_utc: "2026-12-20T00:00:00.000Z" }]]) {
    assert.equal((await verify("stored", requests)).gates.gate_07.passed, false);
  }
});

test("T-10A-01: pendências e versões são verificadas pelos registros da etapa", async () => {
  const snapshot = new Uint8Array([5, 7]);
  const manifest = new Uint8Array([1, 4]);
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const identity = { ...sourceIdentity, snapshot_sha256: digest(snapshot), manifest_sha256: digest(manifest) };
  const files = { snapshot, manifest, approved_head: identity.approved_head, contract_version: identity.contract_version, transformer_version: identity.transformer_version };
  const verify = (sourceFiles: typeof files, issues: { id: string; severity: "blocking" | "review"; state: "open" | "accepted" }[]) => createCutoverReadinessVerifier(async () => ({
    identity,
    snapshotFiles: { identity, content: sourceFiles },
    issueRegister: { identity, content: { issues, approvals: [], evaluated_at_utc: "2026-12-22T03:00:00.000Z" } },
  }))({ stage: "T0", blocking_issues: 0, manifest_matches: true });
  const complete = await verify(files, []);
  assert.equal(complete.gates.gate_02.passed, true);
  assert.equal(complete.gates.gate_08.passed, true);
  assert.equal((await verify({ ...files, manifest: new Uint8Array([4, 1]) }, [])).gates.gate_02.passed, false);
  assert.equal((await verify({ ...files, transformer_version: "different" }, [])).gates.gate_02.passed, false);
  assert.equal((await verify(files, [{ id: "p1", severity: "blocking", state: "open" }])).gates.gate_08.passed, false);
  assert.equal((await verify(files, [{ id: "p1", severity: "review", state: "accepted" }])).gates.gate_08.passed, false);
});

test("T-10A-02/03/04/14: gate de aceite confronta a série, os recibos e o prazo na origem", async () => {
  const aggregates = { snapshot_sha256: sourceIdentity.snapshot_sha256, contract_version: "1", transformer_version: "v1", counts: { source: "1" }, totals: { cents: "0" }, rejections: {} };
  const acceptance = { kind: "acceptance" as const, started_at_utc: "2026-12-22T03:00:00.000Z", evaluated_at_utc: "2026-12-22T04:00:00.000Z", first_rehearsal: { ...aggregates, execution_ref: "run-1" }, second_rehearsal: { ...aggregates, execution_ref: "run-2" }, receipts: fullReceipts };
  const verify = (overrides: Partial<Omit<typeof acceptance, "kind">> & { kind?: "acceptance" | "technical_provisional" } = {}) => createCutoverReadinessVerifier(async () => ({
    identity: sourceIdentity, acceptanceRehearsal: fromOrigin({ ...acceptance, ...overrides }),
  }))({ stage: "T-7", receipts: fullReceipts, acceptance_rehearsal: true });
  const accepted = await verify();
  assert.equal(accepted.gates.gate_13.passed, true);
  assert.doesNotMatch(JSON.stringify(accepted.summary), /run-1|run-2|execution_ref/);
  for (const change of [
    { kind: "technical_provisional" as const },
    { receipts: fullReceipts.slice(0, 1) },
    { started_at_utc: "2026-12-22T02:59:59.000Z" },
    { second_rehearsal: { ...aggregates, execution_ref: "run-2", counts: { source: "2" } } },
    { second_rehearsal: { ...aggregates, execution_ref: "run-1" } },
    { first_rehearsal: { ...aggregates, execution_ref: "" } },
    { second_rehearsal: { ...aggregates, execution_ref: "   " } },
    { first_rehearsal: aggregates as typeof acceptance.first_rehearsal },
    { second_rehearsal: aggregates as typeof acceptance.second_rehearsal },
  ]) assert.equal((await verify(change)).gates.gate_13.passed, false);
});

test("T-10A-05/13: usa tempos medidos e sanitiza os artefatos da mesma origem", async () => {
  const publicArtifact = { snapshot_sha256: sourceIdentity.snapshot_sha256, source_count: "2" };
  const measure = (window: number, artifact: unknown, artifacts: unknown[] = [artifact]) => createCutoverReadinessVerifier(async () => ({
    identity: sourceIdentity,
    rehearsalTimings: fromOrigin({ phase_durations_ms: [100, 201], tests_and_acceptance_ms: 40, agreed_window_ms: window }),
    publicEvidence: fromOrigin(artifacts),
  }))({ stage: "T-7", proposed_window_ms: 999, public_evidence_safe: true });
  const complete = await measure(342, publicArtifact);
  assert.equal(complete.gates.gate_14.passed, true);
  assert.equal(complete.gates.gate_17.passed, true);
  assert.equal((await measure(341, publicArtifact)).gates.gate_14.passed, false);
  assert.equal((await measure(342, { ...publicArtifact, snapshot_sha256: "d".repeat(64) })).gates.gate_17.passed, false);
  assert.equal((await measure(342, { ...publicArtifact, tenant_id: "private" })).gates.gate_17.passed, false);
  const matching = { ...publicArtifact, manifest_sha256: sourceIdentity.manifest_sha256 };
  const conflicting = { ...publicArtifact, manifest_sha256: "c".repeat(64) };
  assert.equal((await measure(342, matching)).gates.gate_17.passed, true, "manifesto coincidente");
  assert.equal((await measure(342, publicArtifact)).gates.gate_17.passed, true, "manifesto omitido");
  const rejected = await Promise.all([[conflicting], [matching, conflicting]].map((artifacts) => measure(342, publicArtifact, artifacts)));
  assert.deepEqual(rejected.map((result) => result.gates.gate_17), [
    { passed: false, reason: "public_evidence_artifacts_invalid" },
    { passed: false, reason: "public_evidence_artifacts_invalid" },
  ]);
  for (const result of rejected) {
    assert.ok(result.blockers.includes("public_evidence_artifacts_invalid"));
    assert.equal("evidence_sha256" in result.gates.gate_17, false);
  }
});
