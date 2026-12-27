import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createCutoverReadinessVerifier, validateCutoverReadiness } from "../src/modules/legacy-import/cutover-gates.js";
import { CUTOVER_GATE_ORIGINS, CUTOVER_STAGES } from "../src/modules/legacy-import/cutover-origins.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020").default;
const schema = JSON.parse(readFileSync(new URL("../docs/migracao-legado/cutover-readiness.schema.json", import.meta.url), "utf8"));
const validate = new Ajv2020().compile(schema);

const sourceDigest = "a".repeat(64);
const expectedRefs = ["D-DONO-0612-M14-LOTE1", "D-DONO-0712-M14-LOTE2", "D-DONO-0712-M14-MIDIA-PRAZO"];
const publicIdentity = { snapshot_sha256: sourceDigest, manifest_sha256: "b".repeat(64), approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1" };
const counts = { source_count: "1", target_count: "1", held_count: "0", structure_only_count: "0" };

test("T-10A-01: schema fixa T−7/T0/abertura, hashes, os 18 gates e bordas públicas", () => {
  for (const stage of CUTOVER_STAGES) {
    const report = validateCutoverReadiness({ stage });
    assert.equal(validate(report.summary), true, JSON.stringify(validate.errors));
    assert.equal(report.summary?.stage, stage);
    assert.equal(report.summary?.status, "blocked");
    assert.deepEqual(Object.keys(report.summary!.gates), Object.keys(CUTOVER_GATE_ORIGINS));
  }
  const blocked = validateCutoverReadiness({ stage: "T0" }).summary!;
  const { gate_18, ...incomplete } = blocked.gates;
  for (const invalid of [
    { ...blocked, stage: "tomorrow" },
    { ...blocked, status: "ready" },
    { ...blocked, ...publicIdentity, ...counts, status: "ready" },
    { ...blocked, ...publicIdentity, ...counts, source_count: 1 },
    { ...blocked, ...publicIdentity, snapshot_sha256: "invalid" },
    { ...blocked, ...publicIdentity, approved_head: "c".repeat(41) },
    { ...blocked, tenant_id: "private" },
    { ...blocked, gates: incomplete },
    { ...blocked, gates: { ...blocked.gates, token: true } },
    { ...blocked, gates: { ...blocked.gates, gate_18: { ...gate_18, evidence_sha256: sourceDigest } } },
    { ...blocked, gates: { ...blocked.gates, gate_18: { passed: false, reason: "legacy_write_freeze_probe_missing" } } },
  ]) assert.equal(validate(invalid), false, JSON.stringify(invalid));
  const gates = Object.fromEntries(Object.keys(blocked.gates).map((id) => [id, { passed: true, evidence_sha256: sourceDigest }]));
  assert.equal(validate({ ...blocked, ...publicIdentity, ...counts, gates, status: "ready" }), true);
});

test("T-10A-13: resumo real só expõe propriedades públicas e agrega as contagens da origem", async () => {
  const batch = "11111111-1111-4111-8111-111111111111";
  const verify = createCutoverReadinessVerifier(async () => ({
    identity: { ...publicIdentity, batch_ref: batch },
    reconciliation: {
      batchId: batch,
      tables: [{ sourceTable: "origin_table", sourceKeys: ["private-row"], preservedKeys: ["private-row"], heldKeys: [], structureOnlyKeys: [] }],
      money: [], fiscal: [], media: [], parity: [],
    },
  }));
  const report = await verify({ stage: "T0", source_count: "7", tenant_id: "private-scope", snapshot_sha256: "1".repeat(64) });
  const summary = report.summary!;
  assert.equal(validate(summary), true, JSON.stringify(validate.errors));
  for (const values of [publicIdentity, counts]) for (const [key, value] of Object.entries(values)) {
    assert.equal(summary[key as keyof typeof summary], value, key);
  }
  assert.deepEqual(summary.decision_refs, expectedRefs);
  assert.deepEqual(Object.keys(summary.gates.gate_05).sort(), ["evidence_sha256", "passed"]);
  assert.doesNotMatch(JSON.stringify(summary), /origin_table|private-row|private-scope|batch_ref/);
});

test("T-10A-14: as decisões respondidas constam do resumo com conjunto fechado", () => {
  const summary = validateCutoverReadiness({ stage: "T-7", decision_refs: ["caller-decision"], open_questions: ["caller-question"] }).summary!;
  assert.deepEqual(summary.decision_refs, expectedRefs);
  assert.equal(validate({ ...summary, decision_refs: expectedRefs.slice(0, 2) }), false);
  assert.equal(validate({ ...summary, decision_refs: [...expectedRefs, "caller-decision"] }), false);
  assert.equal(validate({ ...summary, open_questions: ["caller-question"] }), false);
});
