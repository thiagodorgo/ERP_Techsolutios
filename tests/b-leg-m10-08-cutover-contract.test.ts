import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buildM10CutoverEvidence,
  hashM10CutoverEvidence,
  validateM10CutoverEvidence,
  type M10CutoverEvidenceInput,
} from "../src/modules/legacy-import/contracts/m10-cutover-contract.js";

function sample(): M10CutoverEvidenceInput {
  return JSON.parse(readFileSync(new URL("./fixtures/legacy-m10/cutover-evidence-synthetic.json", import.meta.url), "utf8"));
}

test("M10-08 08b T-B01: m10_cutover@1 fecha 96 de 96 e hash é determinístico", () => {
  const input = sample();
  const evidence = buildM10CutoverEvidence(input);
  assert.equal(evidence.version, "m10_cutover@1");
  assert.equal(evidence.ready, true);
  assert.deepEqual(evidence.traceability, { total: 96, flows: 46, screens: 48, io: 2, covered: 96 });
  assert.deepEqual(evidence.blockers, []);
  const { integritySha256, ...unsigned } = evidence;
  assert.equal(integritySha256, hashM10CutoverEvidence(unsigned));
  assert.equal(integritySha256, buildM10CutoverEvidence({ ...input, prints: [...input.prints].reverse() }).integritySha256);
  assert.deepEqual(validateM10CutoverEvidence(JSON.parse(JSON.stringify(evidence))), evidence);
});

test("M10-08 08b T-B02: blocker de qualquer dimensão força ready false", () => {
  const input = sample();
  const cases = [
    [{ ...input, traceability: { ...input.traceability, covered: 67 } }, "traceability_incomplete"],
    [{ ...input, legacyReconciliation: { ...input.legacyReconciliation, status: "blocked" } }, "legacy_reconciliation_blocked"],
    [{ ...input, offline: { ...input.offline, orphanActions: 1 } }, "orphan_actions"],
    [{ ...input, offline: { ...input.offline, orphanBlobs: 1 } }, "orphan_blobs"],
    [{ ...input, offline: { ...input.offline, duplicateServerEffects: 1 } }, "duplicate_server_effects"],
    [{ ...input, prints: [] }, "print_missing"],
    [{ ...input, prints: input.prints.map((item) => ({ ...item, equal: false })) }, "print_mismatch"],
    [{ ...input, drill: { ...input.drill, phases: [] } }, "drill_incomplete"],
  ] as const satisfies readonly (readonly [unknown, string])[];
  for (const [candidate, code] of cases) {
    const evidence = buildM10CutoverEvidence(structuredClone(candidate) as M10CutoverEvidenceInput);
    assert.equal(evidence.ready, false, code);
    assert.deepEqual(evidence.blockers.map((entry) => entry.code), [code]);
    assert.deepEqual(validateM10CutoverEvidence(evidence), evidence);
  }
  assert.throws(() => buildM10CutoverEvidence({ ...input, prints: [...input.prints, input.prints[0]] }), /m10_cutover_invalid_input/);
  assert.throws(
    () => buildM10CutoverEvidence({ ...input, drill: { ...input.drill, transformerVersion: "" } }),
    /m10_cutover_invalid_input/,
  );
});

test("M10-08 08b T-B03: evidência serializada respeita allowlist", () => {
  const input = sample();
  const evidence = buildM10CutoverEvidence(input);
  assert.deepEqual(Object.keys(evidence).sort(), [
    "batchRef", "blockers", "drill", "integritySha256", "legacyReconciliation", "offline",
    "prints", "ready", "sourceSnapshotSha256", "traceability", "version",
  ]);
  for (const candidate of [
    { ...input, tenant_id: "org-synthetic" },
    { ...input, batchRef: "secret/file" },
    { ...input, drill: { ...input.drill, runId: "synthetic@example.invalid" } },
    { ...input, prints: input.prints.map((item) => ({ ...item, path: "/tmp/synthetic" })) },
    { ...input, drill: { ...input.drill, payload: "dGVzdA==" } },
    { ...input, legacyReconciliation: { ...input.legacyReconciliation, bucket: "synthetic" } },
  ]) {
    assert.throws(() => buildM10CutoverEvidence(candidate), /m10_cutover_invalid_input/);
  }
  assert.throws(() => validateM10CutoverEvidence({ ...evidence, payload: "synthetic" }), /m10_cutover_invalid_evidence/);
  assert.throws(() => validateM10CutoverEvidence({ ...evidence, ready: false }), /m10_cutover_invalid_evidence/);
  const blocked = buildM10CutoverEvidence({ ...input, prints: [] });
  const { integritySha256: _hash, ...unsigned } = blocked;
  const forged = { ...unsigned, blockers: [], ready: true };
  assert.throws(
    () => validateM10CutoverEvidence({ ...forged, integritySha256: hashM10CutoverEvidence(forged) }),
    /m10_cutover_invalid_evidence/,
  );
});
