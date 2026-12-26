import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020").default;
const schema = JSON.parse(readFileSync(new URL("../docs/migracao-legado/cutover-readiness.schema.json", import.meta.url), "utf8"));

test("T-10A-01: schema fixa etapas, hashes, todos os gates e bordas públicas", () => {
  const validate = new Ajv2020().compile(schema);
  const gates = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`gate_${String(i + 1).padStart(2, "0")}`, { passed: true, evidence_sha256: "d".repeat(64) }]));
  const sample = { schema_version: "1", stage: "T-7", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64), approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1", status: "blocked", source_count: "1", target_count: "1", held_count: "0", structure_only_count: "0", gates };
  for (const stage of ["T-7", "T0", "opening"]) assert.equal(validate({ ...sample, stage }), true);
  assert.equal(validate({ ...sample, source_count: 1 }), false);
  assert.equal(validate({ ...sample, snapshot_sha256: "invalid" }), false);
  assert.equal(validate({ ...sample, tenant_id: "private" }), false);
  const { gate_18, ...incomplete } = gates;
  assert.equal(validate({ ...sample, gates: incomplete }), false);
  assert.equal(validate({ ...sample, gates: { ...gates, token: true } }), false);
});
