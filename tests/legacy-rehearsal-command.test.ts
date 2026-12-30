import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import type { DryRehearsalPhase } from "../src/modules/legacy-import/rehearsal.service.js";

const request = {
  organization_ref: "org_ficticia", execution_ref: "ensaio_1",
  identity: {
    batch_ref: "lote_ficticio", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
  },
};
const phases: readonly DryRehearsalPhase[] = [
  "source_frozen", "load", "reconciliation", "restore", "return_pre_open", "return_post_open", "external_effects",
];
const metrics = { media_bytes: "10", peak_disk_bytes: "20", throughput_per_second: "3", rejections: {} };

async function folder(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "ensaio-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function command() {
  return (await import("../scripts/legacy-import/rehearsal.js")).runRehearsalCommand;
}

function ports(order: string[], broken?: DryRehearsalPhase) {
  let tick = 0;
  return {
    now: () => tick++,
    probe: async () => metrics,
    phases: Object.fromEntries(phases.map((phase) => [phase, async () => {
      order.push(phase);
      return phase !== broken;
    }])),
  };
}

test("T-10B-01 · o ensaio cumpre as sete fases em ordem e grava o recibo uma única vez", async (t) => {
  const run = await command();
  const destination = join(await folder(t), "ensaio-1.public.json");
  const order: string[] = [];
  const result = await run(request, destination, ports(order));
  assert.deepEqual(order, phases);
  assert.equal(result.status, "measured");
  assert.equal(result.opening, "blocked");
  const text = await readFile(destination, "utf8");
  assert.deepEqual(JSON.parse(text), { ...metrics, phase_durations_ms: phases.map(() => 1) });
  assert.doesNotMatch(text, /org_ficticia|ensaio_1|lote_ficticio/);

  const again: string[] = [];
  await assert.rejects(run(request, destination, ports(again)), /rehearsal_receipt_exists/);
  assert.deepEqual(again, [], "o destino ocupado é recusado antes de qualquer fase");
  assert.equal(await readFile(destination, "utf8"), text);
});

test("T-10B-01 · fase ausente, reprovada ou com resposta desconhecida para o ensaio sem recibo", async (t) => {
  const run = await command();
  const root = await folder(t);
  for (const [name, answer] of [["ausente", undefined], ["reprovada", false], ["desconhecida", "ok"]] as const) {
    const order: string[] = [];
    const given = ports(order);
    const destination = join(root, name + ".json");
    const result = await run(request, destination, {
      ...given, phases: { ...given.phases, restore: answer === undefined ? undefined : async () => answer as never },
    });
    assert.equal(result.status, "blocked");
    assert.equal("phase" in result && result.phase, "restore");
    assert.deepEqual(order, ["source_frozen", "load", "reconciliation"]);
    await assert.rejects(readFile(destination), { code: "ENOENT" });
  }
  const bare = await run(request, join(root, "sem-fontes.json"));
  assert.equal("phase" in bare && bare.phase, "source_frozen");
});

test("T-10B-11 · o comando recusa execução real, produção, solicitação aberta e entrada inválida", async (t) => {
  const root = await folder(t);
  const cli = fileURLToPath(new URL("../scripts/legacy-import/rehearsal.ts", import.meta.url));
  const file = join(root, "solicitacao.json");
  const start = (args: readonly string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
      encoding: "utf8", timeout: 30_000, env: { ...process.env, NODE_ENV: "test", ...env },
    });
  await writeFile(file, JSON.stringify(request));
  const receipt = join(root, "recibo.json");
  assert.match(start(["--execute"]).stderr, /rehearsal_execute_unavailable/);
  assert.match(start(["--dry-run", file, receipt], { NODE_ENV: "production" }).stderr, /rehearsal_production_forbidden/);
  assert.equal(start([]).status, 2);
  const without = start(["--dry-run", file, receipt]);
  assert.equal(without.status, 1);
  assert.deepEqual(JSON.parse(without.stdout), {
    status: "blocked", opening: "blocked", phase: "source_frozen", reason: "phase_failed",
  });
  await writeFile(file, JSON.stringify({ ...request, organizacao: "extra" }));
  assert.match(start(["--dry-run", file, receipt]).stderr, /rehearsal_request_invalid/);
  await assert.rejects(readFile(receipt), { code: "ENOENT" });
});

test("T-10A-04 · a comparação dos dois ensaios sai pelo mesmo comando e diverge com código 1", async (t) => {
  const root = await folder(t);
  const cli = fileURLToPath(new URL("../scripts/legacy-import/rehearsal.ts", import.meta.url));
  const sample = {
    snapshot_sha256: "a".repeat(64), contract_version: "v1", transformer_version: "v2",
    counts: { linhas: "10" }, totals: { centavos: "12" }, rejections: {},
  };
  const [first, second] = [join(root, "um.json"), join(root, "dois.json")];
  const compare = () => spawnSync(process.execPath, ["--import", "tsx", cli, "--compare", first, second], {
    encoding: "utf8", timeout: 30_000,
  });
  await writeFile(first, JSON.stringify(sample));
  await writeFile(second, JSON.stringify(sample));
  assert.equal(compare().status, 0);
  await writeFile(second, JSON.stringify({ ...sample, totals: { centavos: "13" } }));
  const divergent = compare();
  assert.equal(divergent.status, 1);
  assert.deepEqual(JSON.parse(divergent.stdout).differences, ["totals"]);
});
