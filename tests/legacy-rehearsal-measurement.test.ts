import assert from "node:assert/strict";
import test from "node:test";
import { measureRehearsal } from "../src/modules/legacy-import/rehearsal-measurement.js";

const metrics = { media_bytes: "9007199254740993", peak_disk_bytes: "42", throughput_per_second: "17", rejections: {} };

test("T-10B-08-MEM: medições próprias, ordem, valores exatos e falhas", async () => {
  const run = async (execution_ref: string, ticks: number[]) => {
    const order: string[] = [];
    const result = await measureRehearsal({ execution_ref, now: () => ticks.shift()!, phases: [
      async () => { order.push("restore"); }, async () => { order.push("import"); },
    ], probe: async () => metrics });
    assert.deepEqual(order, ["restore", "import"]);
    return result;
  };
  const first = await run("first", [10, 15, 20, 31]);
  const second = await run("second", [100, 120, 130, 160]);
  assert.equal(first.execution_ref, "first");
  assert.equal(second.execution_ref, "second");
  assert.deepEqual(first.evidence, { ...metrics, phase_durations_ms: [5, 11] });
  assert.deepEqual(second.evidence, { ...metrics, phase_durations_ms: [20, 30] });
  let called = false;
  await assert.rejects(measureRehearsal({ execution_ref: "failed", now: () => 1, phases: [async () => { throw new Error("phase failed"); }, async () => { called = true; }], probe: async () => metrics }), /phase failed/);
  assert.equal(called, false);
  await assert.rejects(measureRehearsal({ execution_ref: "missing", now: () => NaN, phases: [async () => {}], probe: async () => metrics }));
  await assert.rejects(measureRehearsal({ execution_ref: "missing-metric", now: () => 1, phases: [async () => {}], probe: async () => ({ ...metrics, media_bytes: undefined }) }));
});
