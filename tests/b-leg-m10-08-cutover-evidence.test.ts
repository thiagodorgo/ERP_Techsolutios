import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildM10CutoverArtifact, compareM10CutoverRehearsals } from "../scripts/legacy-import/m10-cutover-evidence.mjs";
import { validateM10CutoverEvidence, type M10CutoverEvidenceInput } from "../src/modules/legacy-import/contracts/m10-cutover-contract.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`./fixtures/legacy-m10/${name}.json`, import.meta.url), "utf8"));
}

function rehearsal(number: number) {
  const sample: M10CutoverEvidenceInput = fixture("cutover-evidence-synthetic");
  const { batchRef: _batchRef, legacyReconciliation, prints, ...input } = sample;
  const printPairs = prints.map(({ code }) => {
    const orderedFields = [
      { field: "identidade", label: "Documento sintético", normalizedValue: code },
      { field: "status", label: "Situação sintética", normalizedValue: "controle-de-ensaio" },
    ];
    return { code, legacy: { orderedFields }, erp: { orderedFields: structuredClone(orderedFields) } };
  });
  return {
    input: { ...input, printPairs, drill: { ...input.drill, ...fixture(`drill-${number}-synthetic`) } },
    legacyReconciliation,
  };
}

function services(id: string, reconciliation: M10CutoverEvidenceInput["legacyReconciliation"], sourceSnapshot = "origem-sintetica") {
  const batch = { id, state: "done", source_snapshot: sourceSnapshot, privatePayload: "fixture privada" };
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
  const snapshot = syntheticReconciliationSnapshot();
  const reportA = reconcileLegacySnapshot(snapshot);
  const reportB = reconcileLegacySnapshot({ ...snapshot, batchId: "00000000-0000-4000-8000-000000000002" });
  const rehearsalA = { services: services(reportA.batchId, reportA), measurements: first.input };
  const rehearsalB = { services: services(reportB.batchId, reportB), measurements: second.input };
  const { first: a, second: b, contentSha256, equivalent } = await compareM10CutoverRehearsals(rehearsalA, rehearsalB);
  assert.equal(equivalent, true);
  assert.equal(contentSha256.first, contentSha256.second);
  for (const [evidence, report] of [[a, reportA], [b, reportB]] as const) {
    assert.equal(evidence.batchRef, `sha256:${createHash("sha256").update(report.batchId).digest("hex")}`);
    assert.equal(evidence.legacyReconciliation.integritySha256, report.integritySha256);
  }
  assert.deepEqual(rehearsalA.services.calls, ["load", "reconcile"]);
  assert.deepEqual(rehearsalB.services.calls, ["load", "reconcile"]);
  assert.notEqual(a.batchRef, b.batchRef);
  assert.notEqual(a.legacyReconciliation.integritySha256, b.legacyReconciliation.integritySha256);
  assert.equal(a.ready, true);
  assert.equal(b.ready, true);
  assert.notEqual(a.drill.runId, b.drill.runId);
  assert.notEqual(a.integritySha256, b.integritySha256);
  const sameLot = await compareM10CutoverRehearsals(rehearsalA, {
    services: services(reportA.batchId, reportA), measurements: second.input,
  });
  assert.equal(sameLot.equivalent, false);
  const otherSource = await compareM10CutoverRehearsals(rehearsalA, {
    services: services(reportB.batchId, reportB, "outra-origem-sintetica"),
    measurements: second.input,
  });
  assert.equal(otherSource.first.ready, true);
  assert.equal(otherSource.second.ready, true);
  assert.equal(otherSource.equivalent, false, "lotes que vieram de origens diferentes não provam o mesmo ensaio");

  const sameRun = await compareM10CutoverRehearsals(rehearsalA, {
    services: services(reportB.batchId, reportB), measurements: first.input,
  });
  assert.equal(sameRun.equivalent, false);
  const callsBefore = [...rehearsalA.services.calls];
  await assert.rejects(compareM10CutoverRehearsals(rehearsalA, undefined), /m10_cutover_services_required/);
  assert.deepEqual(rehearsalA.services.calls, callsBefore);

  const [settlement] = snapshot.money;
  const [document] = snapshot.fiscal;
  const changes: Readonly<Record<string, Partial<LegacyReconciliationSnapshot>>> = {
    centavo: {
      money: [{ ...settlement, source: { ...settlement.source, paidCents: "1001", netCents: "901" },
        target: { ...settlement.target, paidCents: "1001", netCents: "901" } }],
    },
    linha: { fiscal: [{ ...document, series: "S2" }] },
    contagem: { fiscal: [{ ...document, sourceCount: 2, targetCount: 2 }] },
  };
  for (const [change, patch] of Object.entries(changes)) {
    const report = reconcileLegacySnapshot({ ...snapshot, batchId: reportB.batchId, ...patch });
    const result = await compareM10CutoverRehearsals(rehearsalA, {
      services: services(report.batchId, report), measurements: second.input,
    });
    assert.equal(result.second.ready, true, change);
    assert.equal(result.equivalent, false, change);
    assert.notEqual(result.contentSha256.first, result.contentSha256.second, change);
  }
});

test("T-B09: o adaptador só aprova os seis pares e compara o vetor ordenado", async () => {
  const { input, legacyReconciliation } = rehearsal(1);
  const injected = services("synthetic-print-batch", legacyReconciliation);
  const ready = await buildM10CutoverArtifact(injected, input);
  assert.equal(ready.ready, true);
  assert.equal(ready.prints.length, 6);
  assert.ok(ready.prints.every(({ equal }) => equal));
  assert.doesNotMatch(JSON.stringify(ready), /orderedFields"|normalizedValue|controle-de-ensaio/);

  const [pair, ...remaining] = input.printPairs;
  const fields = pair.erp.orderedFields;
  const differentFields = [
    [...fields].reverse(),
    fields.slice(0, 1),
    fields.map((field, index) => index === 0 ? { ...field, label: "Alterado" } : field),
    fields.map((field, index) => index === 0 ? { ...field, normalizedValue: "Alterado" } : field),
  ];
  for (const orderedFields of differentFields) {
    const evidence = await buildM10CutoverArtifact(injected, {
      ...input,
      printPairs: [{ ...pair, erp: { orderedFields } }, ...remaining],
    });
    assert.equal(evidence.ready, false);
    assert.deepEqual(evidence.blockers, [{ code: "print_mismatch", dimension: "prints", count: 1 }]);
    const mismatch = evidence.prints.find(({ code }) => code === pair.code);
    assert.equal(mismatch?.equal, false);
    assert.notEqual(mismatch?.legacyFixtureSha256, mismatch?.erpFixtureSha256);
  }

  await assert.rejects(buildM10CutoverArtifact(injected, {
    ...input, printPairs: [{ ...pair, legacy: { orderedFields: [] }, erp: { orderedFields: [] } }, ...remaining],
  }), /m10_cutover_invalid_print_pairs/);

  const missing = await buildM10CutoverArtifact(injected, { ...input, printPairs: remaining });
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.blockers, [{ code: "print_missing", dimension: "prints", count: 1 }]);
});

test("T-B09: resumos declarados pelo chamador não contam como prova de impresso", async () => {
  const { input: { printPairs: _printPairs, ...input }, legacyReconciliation } = rehearsal(1);
  const precomputed = fixture("cutover-evidence-synthetic").prints;
  const evidence = await buildM10CutoverArtifact(services("synthetic-print-batch", legacyReconciliation), {
    ...input,
    prints: precomputed,
  });
  assert.equal(evidence.ready, false);
  assert.deepEqual(evidence.blockers, [{ code: "print_missing", dimension: "prints", count: 6 }]);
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
