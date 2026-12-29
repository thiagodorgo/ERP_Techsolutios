import assert from "node:assert/strict";
import test from "node:test";

const identity = {
  batch_ref: "fixture", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const scope = { tenantId: "org", batchId: "batch", identity };
const t0 = "2027-01-01T00:00:00.000Z";

async function unit() {
  const { createPrismaCutoverTransitions } = await import("../src/modules/legacy-import/cutover-state-prisma.repository.js");
  const calls: string[] = [];
  let current: Record<string, unknown> | null = null;
  let nowMs = 100;
  let failAudit = false;
  let active = 0n;
  let previousJobs = 0;
  let approved = true;
  const client = {
    async $transaction(work: (tx: unknown) => Promise<unknown>, options: unknown) {
      assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
      let staged = current;
      const tx = {
        async $executeRaw(sql: TemplateStringsArray, value: string) {
          if (sql.join("").includes("set_config")) return;
          assert.equal(value, "legacy_cutover:org");
          assert.match(sql.join(""), /pg_advisory_xact_lock\(/);
          calls.push("exclusive");
        },
        async $queryRaw(sql: TemplateStringsArray, value: string) {
          assert.equal(value, scope.tenantId);
          if (sql.join("").includes("legacy_cutover_admissions")) return [{ active }];
          calls.push("state");
          return staged ? [{ ...staged, observed_at: new Date(nowMs) }] : [];
        },
        legacyImportBatch: { async findFirst({ where }: { where: unknown }) {
          assert.deepEqual(where, { id: scope.batchId, tenant_id: scope.tenantId });
          calls.push("batch");
          return { id: scope.batchId, dry_run: false, transformer_version: "v2" };
        } },
        legacyCutoverState: {
          async create({ data }: { data: Record<string, unknown> }) {
            calls.push("insert");
            staged = { ...data, prepared_at: new Date(nowMs) };
          },
          async updateMany({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
            assert.equal(where.tenant_id, scope.tenantId);
            assert.equal(where.import_batch_id, scope.batchId);
            assert.equal(where.policy_version, staged?.policy_version);
            calls.push("update");
            staged = { ...staged, ...data };
            return { count: 1 };
          },
        },
        auditLog: { async create({ data }: { data: Record<string, unknown> }) {
          assert.equal(data.tenant_id, scope.tenantId);
          calls.push("audit");
          if (failAudit) throw new Error("audit_failed");
        } },
      };
      const result = await work(tx);
      current = staged;
      return result;
    },
  };
  const service = createPrismaCutoverTransitions(client as never, {
    async readApproval() {
      calls.push("approval");
      return approved ? { ...scope, actorId: "actor", coverageApproved: true, t0, openingApproved: true } : undefined;
    },
    async readPreviousWork() { return { maximumLifetimeMs: 100, previousJobs, previousDispatches: 0 }; },
  });
  return {
    service, calls, state: () => current, setNow: (value: number) => { nowMs = value; },
    failAudit: () => { failAudit = true; }, active: (value: bigint) => { active = value; },
    previousJobs: (value: number) => { previousJobs = value; }, revoke: () => { approved = false; },
  };
}

test("T-2912-01 primeira preparação, prazo e posse, congelamento e abertura no executor", async () => {
  const u = await unit();
  await u.service.prepare(scope);
  assert.deepEqual(u.calls, ["exclusive", "state", "batch", "approval", "insert", "audit"]);
  assert.equal(u.state()?.operational_mode, "PREPARING");
  assert.equal(u.state()?.t0, null);
  u.setNow(200);
  await assert.rejects(u.service.freeze(scope), /cutover_preparation_pending/);
  u.setNow(201);
  u.previousJobs(1);
  await assert.rejects(u.service.freeze(scope), /cutover_previous_work_pending/);
  u.previousJobs(0);
  u.active(1n);
  await u.service.freeze(scope);
  assert.equal(u.state()?.operational_mode, "FROZEN_FOR_LOAD");
  assert.equal(u.state()?.t0, t0);
  await assert.rejects(u.service.open(scope), /cutover_drain_pending/);
  u.active(0n);
  await u.service.open(scope);
  assert.equal(u.state()?.operational_mode, "OPEN");
  assert.equal(u.state()?.phase, "AFTER_OPEN");
  assert.equal(u.state()?.policy_version, 3);
});

test("T-2912-01 recusa outra identidade, revogação e falha de auditoria sem publicar a fase", async () => {
  const u = await unit();
  await u.service.prepare(scope);
  u.setNow(201);
  await assert.rejects(u.service.freeze({ ...scope, identity: { ...identity, batch_ref: "other" } }), /cutover_identity_mismatch/);
  u.failAudit();
  await assert.rejects(u.service.freeze(scope), /audit_failed/);
  assert.equal(u.state()?.operational_mode, "PREPARING");
  u.revoke();
  await assert.rejects(u.service.freeze(scope), /cutover_approval_missing/);
  assert.equal(u.state()?.policy_version, 1);
});

test("T-2912-01 política com T0 incompatível impede decisão de escrita", async () => {
  const { readCutoverPolicy } = await import("../src/modules/legacy-import/cutover-write-gate.js");
  for (const [operational_mode, phase, instant] of [
    ["PRE_FREEZE", "BEFORE_OPEN", t0],
    ["PREPARING", "BEFORE_OPEN", t0],
    ["OPEN", "AFTER_OPEN", null],
    ["FROZEN_FOR_LOAD", "BEFORE_OPEN", "inválido"],
  ]) {
    const tx = {
      async $executeRaw() {},
      async $queryRaw() { return [{ operational_mode, phase, t0: instant }]; },
    };
    await assert.rejects(readCutoverPolicy(tx as never, "org", "shared"), { reason: "cutover_in_progress" });
  }
});
