import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createM03DryRehearsalTarget, runM03Rehearsals, syntheticM03RehearsalRows,
} from "../scripts/legacy-import/m03-rehearsal.mjs";

const EMPTY = { counts: {}, counters: {}, money: {}, keys: [] };

function dryTargets(options: Record<string, unknown> = {}) {
  return [createM03DryRehearsalTarget(), createM03DryRehearsalTarget(options)];
}

test("T-11D-06: two rehearsals replay and rollback with identical hashes and no external calls", async () => {
  const targets = dryTargets();
  const report = await runM03Rehearsals(targets);
  const [first, second] = report.rehearsals;

  assert.equal(report.status, "passed");
  assert.equal(report.rehearsals.length, 2);
  assert.match(first.integrity_sha256, /^[a-f0-9]{64}$/);
  assert.equal(second.integrity_sha256, first.integrity_sha256);
  assert.deepEqual(second, first);
  assert.equal(first.replay_sha256, first.loaded_sha256);
  assert.equal(first.restored_sha256, first.baseline_sha256);
  assert.notEqual(first.interrupted_sha256, first.loaded_sha256);
  assert.notEqual(first.interrupted_sha256, first.baseline_sha256);
  assert.equal(first.reconciliation, "ready");
  assert.equal(first.external_calls, 0);
  // Conferência à mão do dado sintético: 150 lançamentos de 1,05 mais um de 9.007.199.254.740.993 centavos; 2,50 de serviço.
  assert.deepEqual(first.money, { "conta_corrente.cc_saldo": "9007199254756743", "plataforma_valores.pv_valor": "250" });
  assert.deepEqual(first.counts, { conta_corrente: 151, contas: 3, plataforma: 1, plataforma_valores: 1 });
  for (const target of targets) assert.deepEqual(await target.snapshot(), EMPTY);
});

test("T-11D-06: a rehearsal that starts from a non-empty baseline or diverges is refused", async () => {
  const dirty = createM03DryRehearsalTarget();
  await assert.rejects(dirty.load("interrupt"), { message: "legacy_m03_rehearsal_interruption" });
  const before = await dirty.snapshot();
  await assert.rejects(runM03Rehearsals([dirty, createM03DryRehearsalTarget()]), {
    message: "legacy_m03_rehearsal_baseline_not_empty",
  });
  assert.deepEqual(await dirty.snapshot(), before, "a recusa não apaga o que já estava no destino");

  const rows = syntheticM03RehearsalRows();
  rows.conta_corrente[0].cc_saldo = "1.06";
  await assert.rejects(runM03Rehearsals([createM03DryRehearsalTarget(), createM03DryRehearsalTarget({ rows })]), {
    message: "legacy_m03_rehearsals_diverged",
  });
  await assert.rejects(runM03Rehearsals([createM03DryRehearsalTarget()]), { message: "legacy_m03_two_rehearsals_required" });
});

test("T-11D-07: rehearsal failure restores baseline rows counters money and keys", async () => {
  for (const phase of ["interrupt", "resume", "replay", "reconcile"]) {
    const target = createM03DryRehearsalTarget();
    const injected = new Error("falha sintética em " + phase);
    let partial: unknown;
    const fail = async () => { partial = await target.snapshot(); throw injected; };
    const load = target.load;
    const broken = {
      ...target,
      load: async (mode: string) => {
        if (mode === phase && mode !== "interrupt") return fail();
        try { return await load(mode); } catch (error) { if (mode === phase) return fail(); throw error; }
      },
      reconcile: async () => phase === "reconcile" ? fail() : target.reconcile(),
    };
    await assert.rejects(runM03Rehearsals([broken, createM03DryRehearsalTarget()]), injected, phase);
    assert.notDeepEqual(partial, EMPTY, phase + ": a falha acontece com estado parcial gravado");
    assert.deepEqual(await target.snapshot(), EMPTY, phase);
  }
});

test("T-11D-07: a restore that leaves residue, a drifting replay and a money gap are reported", async () => {
  const leftover = createM03DryRehearsalTarget();
  await assert.rejects(runM03Rehearsals([{ ...leftover, restoreBaseline: async () => {} }, createM03DryRehearsalTarget()]), {
    message: "legacy_m03_rehearsal_baseline_not_restored",
  });

  const drifting = createM03DryRehearsalTarget();
  let replayed = false;
  await assert.rejects(runM03Rehearsals([{
    ...drifting,
    load: async (mode: string) => { replayed ||= mode === "replay"; return drifting.load(mode); },
    snapshot: async () => {
      const state = await drifting.snapshot();
      return replayed && state.counts.contas ? { ...state, counters: { ...state.counters, read: "999" } } : state;
    },
  }, createM03DryRehearsalTarget()]), { message: "legacy_m03_rehearsal_replay_changed_state" });
  assert.deepEqual(await drifting.snapshot(), EMPTY);

  const short = createM03DryRehearsalTarget({ tamperStored: (key: string, payload: Record<string, unknown>) =>
    key === "conta_corrente/001" ? { ...payload, cc_saldo: "104" } : payload });
  await assert.rejects(runM03Rehearsals([short, createM03DryRehearsalTarget()]), {
    message: "legacy_m03_rehearsal_reconciliation_blocked",
  });
  assert.deepEqual(await short.snapshot(), EMPTY);
});

test("A-14: any gateway call during a rehearsal is refused even when the caller swallows it", async () => {
  const originals = [globalThis.fetch, http.request];
  for (const call of [
    () => fetch("https://gateway.example.invalid/charges"),
    () => http.request("http://gateway.example.invalid/webhook"),
    async () => (await import("node:https")).get("https://fiscal.example.invalid/nfse"),
  ]) {
    const target = createM03DryRehearsalTarget();
    const calling = { ...target, reconcile: async () => {
      try { await call(); } catch { /* a camada chamadora esconde a recusa */ }
      return target.reconcile();
    } };
    await assert.rejects(runM03Rehearsals([calling, createM03DryRehearsalTarget()]), {
      message: "legacy_m03_rehearsal_external_call",
    });
    assert.deepEqual(await target.snapshot(), EMPTY);
    assert.deepEqual([globalThis.fetch, http.request], originals);
  }
});

test("A-13: the dry-run command writes one receipt and never overwrites it", () => {
  const dir = mkdtempSync(join(tmpdir(), "m03-rehearsal-"));
  const script = fileURLToPath(new URL("../scripts/legacy-import/m03-rehearsal.mjs", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
    encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL: "" },
  });
  try {
    const receipt = join(dir, "recibo.json");
    const done = run("--dry-run", receipt);
    assert.equal(done.status, 0, done.stderr);
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    assert.equal(saved.status, "passed");
    assert.equal(saved.rehearsals[0].integrity_sha256, saved.rehearsals[1].integrity_sha256);
    assert.equal(JSON.stringify(saved).includes("SINTETICO"), false, "o recibo não leva conteúdo de linha");
    writeFileSync(receipt, "anterior");
    assert.equal(run("--dry-run", receipt).status, 1);
    assert.equal(readFileSync(receipt, "utf8"), "anterior");
    assert.equal(run(receipt).status, 2, "sem --dry-run não há execução");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
