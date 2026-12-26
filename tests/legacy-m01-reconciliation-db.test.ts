import assert from "node:assert/strict";
import test from "node:test";

import { reconcile } from "./fixtures/legacy-m01/reconcile.js";
import { createWorld, prepareLoad, readLoad } from "./fixtures/legacy-m01/world.js";

test("legacy-m01-reconciliation-db: T-07 dupla execução e divergência de origem", async (t) => {
  const { h, a, b } = await createWorld(t);
  const input = await prepareLoad(h, a, b);
  await input.archive();
  const first = await input.run();
  const saved = await readLoad(h, a);
  const { report } = reconcile(a, input, saved);
  assert.deepEqual([saved.custody, saved.charges, saved.outbox], [0, 0, 0]);
  const repeated = await input.run();
  const after = await readLoad(h, a);
  assert.equal(repeated.id, first.id);
  assert.deepEqual([repeated.rows_read, repeated.rows_written, repeated.rows_held, repeated.rows_skipped_structure_only],
    [first.rows_read, first.rows_written, first.rows_held, first.rows_skipped_structure_only]);
  assert.deepEqual(after, saved);
  assert.deepEqual(reconcile(a, input, after).report, report);

  const changed = { ...input.rows[0]!, ve_veic_placa: "XYZ9A87" };
  await assert.rejects(input.archive([changed], false), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /source_record_changed:veiculos:[0-9a-f]{64}$/);
    assert.doesNotMatch(error.message, /XYZ9A87/);
    return true;
  });
  assert.deepEqual(await readLoad(h, a), saved);
  const batch = await h.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: a.batchId } });
  assert.deepEqual(batch, repeated);
});
