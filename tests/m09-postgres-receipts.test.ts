import assert from "node:assert/strict";
import test from "node:test";
import * as runner from "../scripts/run-postgres-tests.mjs";

const file = "tests/leg-m09-07-rehearsal-db.test.ts";
const first = {
  version: "m09_rehearsal@1", status: "ready", executionRef: "a".repeat(64),
  batchRef: "b".repeat(64), outcomeSha256: "c".repeat(64), elapsedMs: 8,
  snapshotSha256: "1".repeat(64), scopeSha256: "2".repeat(64),
};
const second = { ...first, executionRef: "d".repeat(64), batchRef: "e".repeat(64) };
const diagnostic = (...receipts: unknown[]) => receipts.map(receipt => "# " + JSON.stringify(receipt)).join("\n");

test("o job PostgreSQL publica os dois recibos opacos do ensaio M09 aprovado", () => {
  assert.deepEqual(runner.m09RehearsalReceipts({
    file, ok: true, output: diagnostic({ ...first, rawSource: "origem-privada" }, second),
  }), [first, second]);
});

test("a publicação exige dois ensaios distintos e compatíveis do arquivo M09 verde", () => {
  const result = { file, ok: true, output: diagnostic(first, second) };
  for (const invalid of [
    { ...result, ok: false }, { ...result, file: "tests/other-db.test.ts" },
    { ...result, output: diagnostic(first) }, { ...result, output: diagnostic(first, first) },
    { ...result, output: diagnostic(first, { ...second, batchRef: first.batchRef }) },
    { ...result, output: diagnostic(first, { ...second, outcomeSha256: "f".repeat(64) }) },
    { ...result, output: diagnostic(first, { ...second, snapshotSha256: "f".repeat(64) }) },
    { ...result, output: diagnostic(first, { ...second, scopeSha256: "f".repeat(64) }) },
    { ...result, output: diagnostic(first, { ...second, status: "blocked" }) },
    { ...result, output: diagnostic(first, { ...second, executionRef: "dado-bruto" }) },
  ]) assert.deepEqual(runner.m09RehearsalReceipts(invalid), []);
});
