import assert from "node:assert/strict";
import test from "node:test";

const scope = { tenantId: "org", importBatchId: "batch", rollbackId: "return" };
const expected = { tenant_id: "org", import_batch_id: "batch", rollback_id: "return" };
const request = {
  phase: "BEFORE_OPEN", event_type: "REQUESTED", event_ref: "request", client_action_id: "action",
  source_occurred_at: new Date("2027-01-01T00:00:00Z"), actor_user_id: "actor", reason_code: "DRILL",
  reason_note: null, metadata: {}, integrity_sha256: "a".repeat(64),
} as const;

test("F1 lê e acrescenta no mesmo executor, com escopo, sequência e repetição idempotente", async () => {
  const { readRollbackEvents, appendRollbackEvent } = await import("../src/modules/legacy-import/rollback-prisma.repository.js");
  const events: unknown[] = [];
  const tx = { legacyCutoverEvent: {
    async findMany(query: unknown) {
      assert.deepEqual(query, { where: expected, orderBy: { sequence_no: "asc" } });
      return events;
    },
    async create({ data }: { data: unknown }) {
      events.push(data);
      return data;
    },
  } } as never;
  const first = await appendRollbackEvent(tx, scope, request);
  assert.deepEqual(first, { ...expected, ...request, sequence_no: 1, previous_hash: null });
  assert.equal(await appendRollbackEvent(tx, scope, request), first);
  await assert.rejects(appendRollbackEvent(tx, scope, { ...request, reason_code: "CHANGED" }), /idempotency_conflict/);
  await assert.rejects(appendRollbackEvent(tx, scope, { ...request, client_action_id: "another", event_type: "FINALIZED" }),
    /legacy_rollback_invalid_transition/);
  assert.equal(events.length, 1);
  const next = await appendRollbackEvent(tx, scope, {
    ...request, client_action_id: "approve", event_type: "PLATFORM_APPROVED", integrity_sha256: "b".repeat(64),
  });
  assert.equal(next.sequence_no, 2);
  assert.equal(next.previous_hash, first.integrity_sha256);
  assert.equal(await readRollbackEvents(tx, scope), events);
});
