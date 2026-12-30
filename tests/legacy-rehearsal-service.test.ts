import assert from "node:assert/strict";
import test from "node:test";
import { runRehearsal } from "../src/modules/legacy-import/rehearsal.service.js";

const metrics = { media_bytes: "123", peak_disk_bytes: "456", throughput_per_second: "7", rejections: {} };

test("T-10B-COMP: cada ensaio grava a própria medição e espera confirmação", async () => {
  const receipts = new Map<string, string>();
  let confirm!: () => void;
  const confirmed = new Promise<void>((resolve) => { confirm = resolve; });
  let returned = false;
  const firstTicks = [10, 15, 20, 31];
  const order: string[] = [];
  const first = runRehearsal({ execution_ref: "first", destination: "first.json", now: () => firstTicks.shift()!,
    phases: [async () => { order.push("restore"); }, async () => { order.push("load"); }],
    probe: async () => { order.push("probe"); return metrics; },
    writer: async (destination, json) => { order.push("write"); receipts.set(destination, json); await confirmed; },
  }).then((value) => { returned = true; return value; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["restore", "load", "probe", "write"]);
  assert.equal(returned, false);
  confirm();
  const result1 = await first;
  const secondTicks = [100, 120];
  const metrics2 = { ...metrics, media_bytes: "999", rejections: { TEST_ROW: "3" } };
  const result2 = await runRehearsal({ execution_ref: "second", destination: "second.json", now: () => secondTicks.shift()!,
    phases: [async () => {}], probe: async () => metrics2,
    writer: async (destination, json) => { receipts.set(destination, json); },
  });
  assert.deepEqual(result1, { execution_ref: "first", evidence: { ...metrics, phase_durations_ms: [5, 11] } });
  assert.deepEqual(result2, { execution_ref: "second", evidence: { ...metrics2, phase_durations_ms: [20] } });
  assert.deepEqual(JSON.parse(receipts.get("first.json")!), result1.evidence);
  assert.deepEqual(JSON.parse(receipts.get("second.json")!), result2.evidence);
  assert.equal("status" in result1.evidence, false);
});

test("controles: falha de fase ou sonda impede gravador", async () => {
  let writes = 0;
  let probes = 0;
  const writer = async () => { writes++; };
  const base = { execution_ref: "run", destination: "receipt", now: () => 1, writer };
  await assert.rejects(runRehearsal({ ...base, phases: [async () => { throw new Error("phase failed"); }], probe: async () => { probes++; return metrics; } }), /phase failed/);
  assert.equal(probes, 0);
  await assert.rejects(runRehearsal({ ...base, phases: [async () => {}], probe: async () => { throw new Error("probe failed"); } }), /probe failed/);
  await assert.rejects(runRehearsal({ ...base, phases: [async () => {}], probe: async () => ({ peak_disk_bytes: "456", throughput_per_second: "7", rejections: {} }) }), /legacy_rehearsal_missing_measurement/);
  assert.equal(writes, 0);
});

test("controle: recusa do destino existente é propagada", async () => {
  const existing = new Map([["receipt", "original"]]);
  const refusal = Object.assign(new Error("exists"), { code: "EEXIST" });
  await assert.rejects(runRehearsal({ execution_ref: "run", destination: "receipt", now: () => 1,
    phases: [async () => {}], probe: async () => metrics,
    writer: async (destination, json) => { if (existing.has(destination)) throw refusal; existing.set(destination, json); },
  }), (error) => error === refusal);
  assert.equal(existing.get("receipt"), "original");
});

test("T-2912-05 · ensaio seco só mede a própria execução e permanece sem autorização", async () => {
  const { runDryRehearsal } = await import("../src/modules/legacy-import/rehearsal.service.js");
  const identity = {
    batch_ref: "synthetic_batch", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v1",
  };
  const scope = { identity, organization_ref: "synthetic_org", execution_ref: "synthetic_run" };
  let tick = 0;
  const order: string[] = [];
  type Phase = import("../src/modules/legacy-import/rehearsal.service.js").DryRehearsalPhase;
  const run = (breakAt?: Phase, foreign = false) => runDryRehearsal({
    ...scope,
    now: () => tick++,
    probe: async () => metrics,
    async executePhase(phase, context) {
      order.push(phase);
      assert.equal(context.mode, "dry-run");
      assert.equal(context.execution_ref, scope.execution_ref);
      return {
        ...scope, phase, status: phase === breakAt && !foreign ? "failed" : "passed",
        execution_ref: phase === breakAt && foreign ? "another_run" : scope.execution_ref,
      };
    },
  });
  const measured = await run();
  assert.equal(measured.status, "measured");
  assert.equal(measured.opening, "blocked");
  assert.deepEqual(order, ["source_frozen", "load", "reconciliation", "restore", "return_pre_open", "return_post_open", "external_effects"]);
  for (const phase of ["source_frozen", "load", "restore", "return_pre_open", "return_post_open"] as const) {
    order.length = 0;
    assert.deepEqual(await run(phase), { status: "blocked", opening: "blocked", phase, reason: "phase_failed" });
    assert.equal(order.at(-1), phase);
  }
  order.length = 0;
  assert.deepEqual(await run("restore", true), {
    status: "blocked", opening: "blocked", phase: "restore", reason: "phase_evidence_mismatch",
  });
  assert.equal(order.at(-1), "restore");
});
