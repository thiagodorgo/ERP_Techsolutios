import assert from "node:assert/strict";
import test from "node:test";

import { readApprovedCutoverLoad } from "../src/modules/legacy-import/cutover-admission-prisma.js";

const identity = {
  batch_ref: "ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};

function stateRow(batchId: string) {
  return {
    ...identity,
    import_batch_id: batchId,
    phase: "BEFORE_OPEN",
    operational_mode: "FROZEN_FOR_LOAD",
    t0: "2027-01-01T00:00:00.000Z",
  };
}

/** Dublê do executor só com as duas portas usadas por readCutoverPolicy. */
function txFor(row: unknown | null) {
  return {
    async $executeRaw() {},
    async $queryRaw() {
      return row === null ? [] : [row];
    },
  } as never;
}

test("readApprovedCutoverLoad devolve o lote aprovado corrente com a identidade", async () => {
  const load = await readApprovedCutoverLoad(txFor(stateRow("batch")), "org", "batch");
  assert.deepEqual(load, { tenantId: "org", batchId: "batch", identity });
});

test("readApprovedCutoverLoad fecha por falta de estado ou lote divergente", async () => {
  assert.equal(await readApprovedCutoverLoad(txFor(null), "org", "batch"), undefined);
  assert.equal(await readApprovedCutoverLoad(txFor(stateRow("batch")), "org", "different"), undefined);
});