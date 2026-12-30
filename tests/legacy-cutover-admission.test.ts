import assert from "node:assert/strict";
import test from "node:test";
import {
  admitCutoverWork,
  readCutoverDrain,
  type CutoverAdmissionStore,
} from "../src/modules/legacy-import/cutover-admission.js";

test("trabalho admitido continua contado após congelar, e novas admissões param", async () => {
  const states = new Map([["alpha", "PREPARING"], ["beta", "PRE_FREEZE"]]);
  const active = new Map<string, Set<string>>();
  const calls: string[] = [];
  const store: CutoverAdmissionStore = {
    async readMode(tenantId, lock) {
      calls.push(`mode:${tenantId}:${lock}`);
      return states.get(tenantId);
    },
    async insert(tenantId, id, edge) {
      calls.push(`insert:${tenantId}:${edge}`);
      const entries = active.get(tenantId) ?? new Set<string>();
      entries.add(id);
      active.set(tenantId, entries);
    },
    async count(tenantId) {
      return BigInt(active.get(tenantId)?.size ?? 0);
    },
  };
  assert.equal(await admitCutoverWork(store, "alpha", "old", "http"), "old");
  assert.deepEqual(calls, ["mode:alpha:shared", "insert:alpha:http"]);
  states.set("alpha", "FROZEN_FOR_LOAD");
  for (const edge of ["http", "job", "dispatch"] as const) {
    assert.equal(await admitCutoverWork(store, "alpha", "new", edge), undefined);
  }
  assert.equal(await admitCutoverWork(store, "beta", "work", "job"), null);
  assert.deepEqual(await readCutoverDrain(store, "alpha"), { ready: false, active: 1n });
  active.get("alpha")!.delete("old");
  assert.deepEqual(await readCutoverDrain(store, "alpha"), { ready: true, active: 0n });
  assert.deepEqual(await readCutoverDrain(store, "beta"), { ready: false });
  assert.equal(calls.includes("mode:alpha:exclusive"), true);
});

test("estado desconhecido não admite trabalho nem habilita a carga", async () => {
  const store: CutoverAdmissionStore = {
    async readMode() { return "unexpected"; },
    async insert() { throw new Error("inserção indevida"); },
    async count() { throw new Error("contagem indevida"); },
  };
  assert.equal(await admitCutoverWork(store, "alpha", "new", "dispatch"), undefined);
  assert.deepEqual(await readCutoverDrain(store, "alpha"), { ready: false });
});

test("CA-2912-07 · a captura só passa com a volta congelada e sem admissões pendentes", async () => {
  let mode = "OPEN";
  let active = 1n;
  const calls: string[] = [];
  const store: CutoverAdmissionStore = {
    async readMode(tenantId, lock) { calls.push(`${tenantId}:${lock}`); return mode; },
    async insert() { throw new Error("inserção indevida"); },
    async count(tenantId) { calls.push(`${tenantId}:count`); return active; },
  };
  assert.deepEqual(await readCutoverDrain(store, "alpha", "FROZEN_FOR_ROLLBACK"), { ready: false });
  assert.deepEqual(calls, ["alpha:exclusive"]);
  mode = "FROZEN_FOR_LOAD";
  assert.deepEqual(await readCutoverDrain(store, "alpha", "FROZEN_FOR_ROLLBACK"), { ready: false });
  mode = "FROZEN_FOR_ROLLBACK";
  assert.deepEqual(await readCutoverDrain(store, "alpha", "FROZEN_FOR_ROLLBACK"), { ready: false, active: 1n });
  active = 0n;
  assert.deepEqual(await readCutoverDrain(store, "alpha", "FROZEN_FOR_ROLLBACK"), { ready: true, active: 0n });
  assert.deepEqual(await readCutoverDrain(store, "alpha"), { ready: false });
});

test("T-2912-02 organização comum faz uma leitura e nunca grava admissão", async () => {
  for (const mode of [undefined, "PRE_FREEZE", "OPEN"]) {
    const calls: string[] = [];
    const store: CutoverAdmissionStore = {
      async readMode(tenant, lock) {
        calls.push(tenant + ":" + lock);
        return mode;
      },
      async insert() { calls.push("insert"); },
      async count() { calls.push("count"); return 0n; },
    };
    for (const edge of ["http", "job", "dispatch"] as const) {
      calls.length = 0;
      assert.equal(await admitCutoverWork(store, "normal", "id", edge), null);
      assert.deepEqual(calls, ["normal:shared"]);
    }
  }
});
