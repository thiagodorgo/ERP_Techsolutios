import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import { computeCutoverWindow } from "../src/modules/legacy-import/cutover-gates.js";

test("T-10A-05: a janela usa a maior duração medida, margem de 1,5 e testes e aceite", () => {
  assert.equal(computeCutoverWindow([100, 201, 75], 40), 342);
  assert.equal(computeCutoverWindow([3, 2], 0), 5);
  assert.equal(computeCutoverWindow([0], 8), 8);
});

test("T-10A-05: a janela rejeita durações ausentes, inválidas ou inexatas", () => {
  assert.throws(() => computeCutoverWindow([], 0));
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => computeCutoverWindow([1, invalid], 0));
    assert.throws(() => computeCutoverWindow([1], invalid));
  }
  assert.throws(() => computeCutoverWindow([1], Number.MAX_SAFE_INTEGER));
});

test("T-10A-04: compara snapshot, contagens, totais e rejeições dos ensaios", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const sample = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { source: "10" }, totals: { cents: "12" }, rejections: { invalid: "2" } };
  assert.deepEqual(compareIntegralRehearsals(sample, sample), { consistent: true, differences: [] });
  const result = compareIntegralRehearsals(sample, { ...sample, snapshot_sha256: "b".repeat(64), counts: { source: "11" }, totals: { cents: "13" }, rejections: { invalid: "3" } });
  assert.equal(result.consistent, false);
  assert.deepEqual(result.differences, ["snapshot_sha256", "counts", "totals", "rejections"]);
});

test("T-10A-04: comparação ignora ordem das chaves e rejeita ausência de dados", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const first = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { a: "1", b: "2" }, totals: { cents: "0" }, rejections: {} };
  const second = { ...first, counts: { b: "2", a: "1" } };
  assert.equal(compareIntegralRehearsals(first, second).consistent, true);
  assert.equal(compareIntegralRehearsals(first, {}).consistent, false);
});

test("T-10A-12: evidência pública rejeita campos privados mesmo aninhados", async () => {
  const { sanitizeCutoverEvidence } = await import("../src/modules/legacy-import/cutover-gates.js");
  assert.equal(typeof sanitizeCutoverEvidence, "function");
  for (const key of ["tenant_id", "token", "path", "bucket", "storage_key", "base64"]) {
    assert.throws(() => sanitizeCutoverEvidence({ counts: { [key]: "sensitive" } }));
  }
});

test("T-10A-13: evidência pública conserva somente os agregados permitidos", async () => {
  const { sanitizeCutoverEvidence } = await import("../src/modules/legacy-import/cutover-gates.js");
  const evidence = { snapshot_sha256: "a".repeat(64), source_count: "100", target_count: "95", held_count: "5", structure_only_count: "0", status: "blocked" };
  assert.deepEqual(sanitizeCutoverEvidence(evidence), evidence);
  assert.throws(() => sanitizeCutoverEvidence({ ...evidence, unexpected: "private" }));
});

test("T-10A-04: versão e transformador dos dois ensaios devem coincidir", async () => {
  const { compareIntegralRehearsals } = await import("../src/modules/legacy-import/cutover-gates.js");
  const sample = { snapshot_sha256: "a".repeat(64), contract_version: "1", transformer_version: "v1", counts: { source: "1" }, totals: { cents: "0" }, rejections: {} };
  assert.equal(compareIntegralRehearsals(sample, { ...sample, transformer_version: "v2" }).consistent, false);
  assert.equal(compareIntegralRehearsals(sample, { ...sample, contract_version: "2" }).consistent, false);
});

