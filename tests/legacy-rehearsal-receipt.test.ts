import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeRehearsalReceipt, writeRehearsalReceiptFile } from "../src/modules/legacy-import/rehearsal-receipt.js";

test("T-10B-16: recibo publico em memoria valida antes de escrever", async () => {
  const writes: Array<{ destination: string; json: string }> = [];
  const writer = async (destination: string, json: string) => { writes.push({ destination, json }); };
  const evidence = { status: "ready", source_count: "12", phase_durations_ms: [1, 2] };
  await writeRehearsalReceipt("receipt.json", evidence, writer);
  assert.deepEqual(writes, [{ destination: "receipt.json", json: `${JSON.stringify(evidence, null, 2)}\n` }]);
  await assert.rejects(writeRehearsalReceipt("receipt.json", { ...evidence, token: "private" }, writer));
  assert.equal(writes.length, 1);
});

test("T-10B-07: criacao exclusiva conserva bytes do primeiro recibo", async () => {
  const directory = await mkdtemp(join(tmpdir(), "legacy-rehearsal-receipt-"));
  const destination = join(directory, "receipt.json");
  const first = { status: "ready", source_count: "12" };
  await writeRehearsalReceipt(destination, first, writeRehearsalReceiptFile);
  const bytes = await readFile(destination);
  assert.equal(bytes.toString("utf8"), `${JSON.stringify(first, null, 2)}\n`);
  await assert.rejects(writeRehearsalReceipt(destination, { status: "blocked" }, writeRehearsalReceiptFile), { code: "EEXIST" });
  assert.deepEqual(await readFile(destination), bytes);
});
