import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildM10CutoverArtifact } from "../scripts/legacy-import/m10-cutover-evidence.mjs";
import { validateM10CutoverEvidence, type M10CutoverEvidenceInput } from "../src/modules/legacy-import/contracts/m10-cutover-contract.js";

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`./fixtures/legacy-m10/${name}.json`, import.meta.url), "utf8"));
}

function rehearsal(number: number) {
  const sample: M10CutoverEvidenceInput = fixture("cutover-evidence-synthetic");
  const { batchRef: _batchRef, legacyReconciliation, ...input } = sample;
  return { input: { ...input, drill: { ...input.drill, ...fixture(`drill-${number}-synthetic`) } }, legacyReconciliation };
}

function services(id: string, reconciliation: M10CutoverEvidenceInput["legacyReconciliation"]) {
  const batch = { id, state: "done", privatePayload: "fixture privada" };
  const calls: string[] = [];
  return {
    calls,
    load: async () => { calls.push("load"); return batch; },
    reconcile: async (loaded: unknown) => {
      calls.push("reconcile");
      assert.equal(loaded, batch);
      return { batchId: id, ...reconciliation, privatePayload: "fixture privada" };
    },
  };
}

test("T-D01: dois ensaios sintéticos produzem o mesmo conteúdo reconciliado", async () => {
  const first = rehearsal(1);
  const second = rehearsal(2);
  const a = await buildM10CutoverArtifact(services("synthetic-batch-1", first.legacyReconciliation), first.input);
  const b = await buildM10CutoverArtifact(services("synthetic-batch-2", second.legacyReconciliation), second.input);
  assert.equal(a.ready, true);
  assert.equal(b.ready, true);
  assert.notEqual(a.drill.runId, b.drill.runId);
  assert.notEqual(a.integritySha256, b.integritySha256);
  const content = ({ batchRef, drill, integritySha256, ...stable }: ReturnType<typeof validateM10CutoverEvidence>) =>
    ({ ...stable, phases: drill.phases, appVersion: drill.appVersion, transformerVersion: drill.transformerVersion });
  assert.deepEqual(content(a), content(b));
  const checksum = (artifact: typeof a) => createHash("sha256").update(JSON.stringify(content(artifact))).digest("hex");
  assert.equal(checksum(a), checksum(b));
});

test("T-D02: evidência privada contém só a allowlist e vincula a reconciliação ao lote", async () => {
  const { input, legacyReconciliation } = rehearsal(1);
  const injected = services("synthetic-batch-1", legacyReconciliation);
  const evidence = await buildM10CutoverArtifact(injected, input);
  assert.deepEqual(injected.calls, ["load", "reconcile"]);
  assert.deepEqual(validateM10CutoverEvidence(evidence), evidence);
  assert.deepEqual(evidence.legacyReconciliation, legacyReconciliation);
  assert.doesNotMatch(JSON.stringify(evidence), /privatePayload|fixture privada|synthetic-batch-1/);
  await assert.rejects(buildM10CutoverArtifact({
    ...injected, reconcile: async () => ({ ...legacyReconciliation, batchId: "other-batch" }),
  }, input), /m10_cutover_reconciliation_batch_mismatch/);
});

test("T-D03: execução direta ou serviço ausente falha fechado", async () => {
  const { input } = rehearsal(1);
  await assert.rejects(buildM10CutoverArtifact(undefined, input), /m10_cutover_services_required/);
  const script = fileURLToPath(new URL("../scripts/legacy-import/m10-cutover-evidence.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /m10_cutover_services_required/);
});

test("T-D05: blocker propaga prontidão falsa e carga falha não produz artefato", async () => {
  const { input, legacyReconciliation } = rehearsal(1);
  const blocked = await buildM10CutoverArtifact(
    services("synthetic-batch-1", { ...legacyReconciliation, status: "blocked" }), input,
  );
  assert.equal(blocked.ready, false);
  assert.deepEqual(blocked.blockers.map(({ code }) => code), ["legacy_reconciliation_blocked"]);
  let reconciled = false;
  await assert.rejects(buildM10CutoverArtifact({
    load: async () => ({ id: "synthetic-batch-1", state: "failed" }),
    reconcile: async () => { reconciled = true; },
  }, input), /m10_cutover_load_incomplete/);
  assert.equal(reconciled, false);
});
