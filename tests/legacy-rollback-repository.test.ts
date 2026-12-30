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

test("T-07 · executar duas vezes devolve o resultado gravado e conteúdo divergente dá 409", async () => {
  const { appendRollbackEvent, createPrismaLegacyRollbackService } =
    await import("../src/modules/legacy-import/rollback-prisma.repository.js");
  const events: unknown[] = [];
  let mode = "FROZEN_FOR_LOAD";
  let effects = 0;
  const tx = {
    async $executeRaw() {},
    async $queryRaw() { return [{
      phase: "BEFORE_OPEN", operational_mode: mode, import_batch_id: scope.importBatchId, t0: "2027-01-01T00:00:00Z",
    }]; },
    legacyCutoverEvent: {
      async findMany() { return events; },
      async create({ data }: { data: unknown }) { events.push(data); return data; },
    },
    legacyImportBatch: { async updateMany() { effects += 1; return { count: 1 }; } },
    legacyCutoverState: { async updateMany() { mode = "FROZEN_FOR_ROLLBACK"; return { count: 1 }; } },
  };
  for (const [eventType, metadata] of [
    ["REQUESTED", {}],
    ["PLATFORM_APPROVED", {}],
    ["GROUP_APPROVED", {}],
    ["PREOPEN_READY", { rehearsalRef: "rehearsal_1" }],
  ] as const) {
    await appendRollbackEvent(tx as never, scope, {
      ...request, event_type: eventType, metadata, client_action_id: eventType,
    });
  }
  const service = createPrismaLegacyRollbackService({
    async $transaction(run: (executor: typeof tx) => unknown) { return run(tx); },
  } as never, async () => true);
  const context = { actorUserId: "actor", reasonCode: "legacy_rollback_executed", reasonNote: "", clientActionId: "execute-1" };
  const first = await service.executeBeforeOpen(scope.tenantId, scope.importBatchId, scope.rollbackId, context);
  const replay = await service.executeBeforeOpen(scope.tenantId, scope.importBatchId, scope.rollbackId, context);
  assert.deepEqual(replay, first);
  await assert.rejects(() => service.executeBeforeOpen(scope.tenantId, scope.importBatchId, scope.rollbackId, {
    ...context, reasonNote: "mudou",
  }), { statusCode: 409, reason: "idempotency_conflict" });
  await assert.rejects(() => service.executeBeforeOpen(scope.tenantId, scope.importBatchId, scope.rollbackId, {
    ...context, clientActionId: "execute-2",
  }), { statusCode: 409 });
  assert.equal(effects, 1);
  assert.equal(events.length, 5);
});
