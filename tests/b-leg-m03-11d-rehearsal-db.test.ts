import "dotenv/config";

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { runM03Rehearsals, syntheticM03RehearsalRows } from "../scripts/legacy-import/m03-rehearsal.mjs";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { clearM03Import, createM03DbRehearsalTarget } from "./helpers/m03-rehearsal-db.js";

const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];
let role: Promise<EphemeralRole> | undefined;

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      await clearM03Import(client, tenantId);
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try { if (role) await (await role).drop(); } finally { await client.$disconnect(); }
  }
});

async function openTarget() {
  const appClient = (await (role ??= createEphemeralRole(client!, url!))).client;
  const target = await createM03DbRehearsalTarget(client!, appClient, syntheticM03RehearsalRows());
  tenants.push(target.tenantId);
  return target;
}

test("T-11D-06 -db: two rehearsals replay and rollback with identical hashes and no external calls", { skip: !url }, async () => {
  const targets = [await openTarget(), await openTarget()];
  const baselines = [await targets[0]!.snapshot(), await targets[1]!.snapshot()];
  const { rehearsals: [first, second] } = await runM03Rehearsals(targets);

  assert.equal(second.integrity_sha256, first.integrity_sha256);
  assert.equal(first.replay_sha256, first.loaded_sha256);
  assert.equal(first.restored_sha256, first.baseline_sha256);
  assert.equal(first.external_calls, 0);
  assert.deepEqual(first.money, { "conta_corrente.cc_saldo": "9007199254756743", "plataforma_valores.pv_valor": "250" });
  assert.equal(first.counters.read, "156");
  assert.equal(first.counts.historical_records, 156);
  // A carga só escreve no acervo e no controle da importação: nenhum título, baixa, cobrança ou fila de envio.
  const sources = new Set(Object.keys(syntheticM03RehearsalRows()));
  assert.deepEqual(Object.keys(first.counts).filter((name) => !sources.has(name) && !/^(historical|legacy)_/.test(name)), []);
  assert.deepEqual([await targets[0]!.snapshot(), await targets[1]!.snapshot()], baselines);
});

test("T-11D-07 -db: rehearsal failure restores baseline rows counters money and keys", { skip: !url }, async () => {
  const target = await openTarget();
  const baseline = await target.snapshot();
  const injected = new Error("falha sintética depois da retomada");
  let partial: Awaited<ReturnType<typeof target.snapshot>> | undefined;
  await assert.rejects(runM03Rehearsals([
    { ...target, reconcile: async () => { partial = await target.snapshot(); throw injected; } },
    await openTarget(),
  ]), injected);
  assert.equal(partial?.keys.length, 156, "a falha acontece com a carga inteira gravada");
  assert.deepEqual(await target.snapshot(), baseline);
});
