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

test("T-07 · solicitação e carimbos mantêm a chave e recusam atos fora de ordem", async () => {
  const { createPrismaLegacyRollbackService } = await import("../src/modules/legacy-import/rollback-prisma.repository.js");
  const events: unknown[] = [];
  const tx = {
    async $executeRaw() {},
    async $queryRaw() { return [{
      phase: "BEFORE_OPEN", operational_mode: "FROZEN_FOR_LOAD", import_batch_id: scope.importBatchId, t0: "2027-01-01T00:00:00Z",
    }]; },
    legacyCutoverEvent: {
      async findMany() { return events; },
      async create({ data }: { data: unknown }) { events.push(data); return data; },
    },
  };
  const client = {
    async $transaction(run: (executor: typeof tx) => unknown) { return run(tx); },
  } as never;
  const service = createPrismaLegacyRollbackService(client, undefined, undefined, undefined, {
    async revalidateStamp(_tx, _scope, input) { return input.actorUserId !== "invalid_manager"; },
    async readPreOpenRehearsal() { return undefined; },
  });
  const context = { actorUserId: "platform", reasonCode: "legacy_rollback_requested", reasonNote: "", clientActionId: "request-1" };
  const first = await service.requestRollback!(scope.tenantId, scope.importBatchId, "BEFORE_OPEN", context);
  assert.equal(first.status, "REQUESTED");
  assert.deepEqual(await service.requestRollback!(scope.tenantId, scope.importBatchId, "BEFORE_OPEN", context), first);
  await assert.rejects(() => service.requestRollback!(scope.tenantId, scope.importBatchId, "AFTER_OPEN", context),
    { reason: "idempotency_conflict", statusCode: 409 });
  const group = { ...context, actorUserId: "manager", clientActionId: "group-1" };
  await assert.rejects(() => service.approveRollback!(scope.tenantId, scope.importBatchId, first.rollbackId, "GROUP_APPROVED", group),
    { reason: "legacy_rollback_invalid_transition", statusCode: 409 });
  const platform = { ...context, clientActionId: "platform-1" };
  await service.approveRollback!(scope.tenantId, scope.importBatchId, first.rollbackId, "PLATFORM_APPROVED", platform);
  await assert.rejects(() => service.approveRollback!(scope.tenantId, scope.importBatchId, first.rollbackId, "GROUP_APPROVED", {
    ...group, actorUserId: "invalid_manager",
  }), { reason: "legacy_rollback_not_approved", statusCode: 409 });
  const approved = await service.approveRollback!(scope.tenantId, scope.importBatchId, first.rollbackId, "GROUP_APPROVED", group);
  assert.deepEqual(await service.approveRollback!(scope.tenantId, scope.importBatchId, first.rollbackId, "GROUP_APPROVED", group), approved);
  const offline = createPrismaLegacyRollbackService(client);
  assert.deepEqual(await offline.requestRollback(scope.tenantId, scope.importBatchId, "BEFORE_OPEN", context), first);
  assert.deepEqual(await offline.approveRollback(scope.tenantId, scope.importBatchId, first.rollbackId, "GROUP_APPROVED", group), approved);
  await assert.rejects(offline.requestRollback(scope.tenantId, scope.importBatchId, "BEFORE_OPEN", {
    ...context, clientActionId: "request-new",
  }), { reason: "legacy_rollback_unavailable", statusCode: 503 });
  assert.equal(events.length, 3);
});

test("A-07 · replay persistido continua disponível quando a fonte operacional sai do ar", async () => {
  const { createPrismaLegacyRollbackService } = await import("../src/modules/legacy-import/rollback-prisma.repository.js");
  const context = { actorUserId: "platform", reasonCode: "drill", reasonNote: "", clientActionId: "recorded_action" };
  let mode = "OPEN";
  let previousHash: string | null = null;
  const events: unknown[] = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED"].map((eventType, index) => {
    const integrity = String(index + 1).repeat(64);
    const event = {
      ...expected, ...request, phase: "AFTER_OPEN", event_type: eventType, client_action_id: eventType,
      sequence_no: index + 1, previous_hash: previousHash, integrity_sha256: integrity,
    };
    previousHash = integrity;
    return event;
  });
  const tx = {
    async $executeRaw() {},
    async $queryRaw() {
      return [{
        phase: "AFTER_OPEN", operational_mode: mode, import_batch_id: scope.importBatchId,
        t0: "2027-01-01T00:00:00Z",
      }];
    },
    legacyCutoverState: {
      async updateMany() { mode = "FROZEN_FOR_ROLLBACK"; return { count: 1 }; },
    },
    legacyCutoverEvent: {
      async findMany() { return events; },
      async createMany({ data }: { data: unknown[] }) { events.push(...data); return { count: data.length }; },
    },
  };
  const client = {
    async $transaction(run: (executor: typeof tx) => unknown) { return run(tx); },
  } as never;
  const online = createPrismaLegacyRollbackService(client, undefined, undefined, () => ({
    async revalidateApprovals() { return true; },
    async verifyDrain() { return false; },
    async readFacts() { return []; },
    async verifyReentry() { return false; },
    async readReconciliation() { return undefined; },
  }));
  const freeze = { eventType: "WRITES_FROZEN" } as const;
  const args = [scope.tenantId, scope.importBatchId, scope.rollbackId] as const;
  const recorded = await online.executeAfterOpen(...args, freeze, context);
  assert.deepEqual(recorded, { phase: "AFTER_OPEN", status: "WRITES_FROZEN" });
  const service = createPrismaLegacyRollbackService(client);
  assert.deepEqual(await service.executeAfterOpen(...args, freeze, context), recorded);
  await assert.rejects(service.executeAfterOpen(...args, freeze, { ...context, reasonNote: "divergente" }),
    { statusCode: 409, reason: "idempotency_conflict" });
  await assert.rejects(service.executeAfterOpen(...args, { eventType: "EVENTS_CAPTURED" },
    { ...context, clientActionId: "new_action" }), { statusCode: 503, reason: "legacy_rollback_unavailable" });
  assert.equal(events.length, 4);
});
