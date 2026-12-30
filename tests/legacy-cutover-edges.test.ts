import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { JobQueue } = await import("../src/infra/jobs/job.queue.js");
const { JobRegistry } = await import("../src/infra/jobs/job.registry.js");
const { JobWorker } = await import("../src/infra/jobs/job.worker.js");
const { dispatchNextPendingNfse, resolveStalledNfseDispatch } = await import("../src/modules/fiscal/nfse-dispatch.jobs.js");
const { createPrismaLegacyImportRunTarget } = await import("../src/modules/legacy-import/legacy-import-run-prisma.js");

const blocked = {
  async begin() { return undefined; },
  async complete() { assert.fail("baixa sem admissão"); },
};

test("T-2912-02 HTTP aceita leitura verificada e recusa escrita, inclusive GET de upload", async () => {
  const { createCutoverHttpGuard } = await import("../src/modules/legacy-import/cutover-work.js");
  const middleware = createCutoverHttpGuard(blocked);
  for (const [method, path, status] of [
    ["GET", "/roles", 200], ["POST", "/roles", 409], ["GET", "/upload-url", 409], ["PATCH", "/new", 409],
    ["GET", "/legacy-import/batches/batch/rollback/rollback", 200],
    ["GET", "/legacy-import/rollback/current", 200], ["POST", "/legacy-import/rollback/current", 409],
    ["POST", "/legacy-import/batches/batch/rollback/rollback/execute-before-open", 200],
    ["POST", "/legacy-import/run", 200],
    ["POST", "/legacy-import/run/other", 409],
    ["POST", "/legacy-import/batches/batch/rollback/rollback", 409],
  ] as const) {
    let result = 0;
    const res = Object.assign(new EventEmitter(), {
      status(code: number) { result = code; return this; },
      json(body: { error: { reason: string } }) { assert.equal(body.error.reason, "cutover_in_progress"); },
    });
    await middleware({ method, path, actor: { tenantId: "frozen" } } as never, res as never, (error) => {
      if (error) throw error;
      result = 200;
    });
    assert.equal(result, status);
  }
});

test("T-2912-02 job recusado antes de mudar a posse ou consumir tentativa", async () => {
  const job = { id: "job", tenantId: "frozen", name: "notification-dispatch", payload: {}, attempts: 0 };
  const calls: string[] = [];
  const queue = new JobQueue({ redis: { async command(op: string) {
    calls.push(op);
    if (op === "GET") return JSON.stringify(job);
    if (op === "LINDEX" || op === "LPOP") return job.id;
    return null;
  } } as never });
  const registry = new JobRegistry();
  registry.register("notification-dispatch", () => { calls.push("handler"); });
  const worker = new JobWorker({ registry, queue, admission: blocked, captureJobExecution: async () => {} });
  await assert.rejects(worker.processNextJob(), { reason: "cutover_in_progress" });
  assert.deepEqual(calls, ["ZRANGEBYSCORE", "LINDEX", "GET", "EVAL"]);
});

test("JP-4 · cotação pública congelada mantém o link e não registra abertura", async () => {
  const { RlsPrismaPurchaseQuoteRepository } = await import("../src/modules/purchase-quotes/purchase-quote-prisma.repository.js");
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const quoteId = "00000000-0000-4000-8000-000000000002";
  const calls: string[] = [];
  let open = false;
  const tx = {
    async $executeRaw() {},
    async $queryRaw(query: TemplateStringsArray) {
      const sql = query.join(" ");
      if (sql.includes("legacy_cutover_states")) {
        calls.push("policy");
        return [{
          phase: open ? "AFTER_OPEN" : "BEFORE_OPEN",
          operational_mode: open ? "OPEN" : "FROZEN_FOR_LOAD",
          t0: "2027-01-01T00:00:00.000Z",
        }];
      }
      if (sql.includes("UPDATE purchase_quotes")) calls.push("consume");
      return [{ tenant_id: tenantId, id: quoteId, available: true, share_snapshot: {} }];
    },
    purchaseQuoteShareAccess: { async create() { calls.push("audit"); } },
  };
  const repository = new RlsPrismaPurchaseQuoteRepository({
    async $transaction(work: (executor: typeof tx) => unknown) { return work(tx); },
  } as never);
  await assert.rejects(repository.consumeShare("a".repeat(64), new Date("2027-01-01T00:00:00.000Z"), null),
    { reason: "cutover_in_progress" });
  assert.deepEqual(calls, ["policy"]);
  open = true;
  await repository.consumeShare("a".repeat(64), new Date("2027-01-01T00:00:00.000Z"), null);
  assert.deepEqual(calls, ["policy", "policy", "consume", "audit"]);
});

test("T-2912-04 despacho e resolução recusam antes do lease", async () => {
  const calls: string[] = [];
  const dependencies = {
    admission: blocked,
    repository: {
      async leaseNextPending() { calls.push("lease"); },
      async leaseForResolution() { calls.push("resolution"); },
    },
  };
  for (const dispatch of [dispatchNextPendingNfse, resolveStalledNfseDispatch]) {
    await assert.rejects(dispatch("frozen", dependencies as never), { reason: "cutover_in_progress" });
  }
  assert.deepEqual(calls, []);
});

test("T-2912-03 retomada sem lote aprovado recusa antes de consultar ou renovar lease", async () => {
  const calls: string[] = [];
  const tx = {
    async $executeRaw() { calls.push("lock"); },
    async $queryRaw() { calls.push("policy"); return []; },
    legacyImportBatch: { async findFirst() { calls.push("batch"); return null; } },
  };
  const target = createPrismaLegacyImportRunTarget({
    async $transaction(work: (tx: unknown) => unknown) { return work(tx); },
  } as never);
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), { reason: "cutover_in_progress" });
  assert.deepEqual(calls, ["lock", "lock", "policy"]);
});
test("T-2912-03 carga exige a identidade, o lote e o dreno no executor", async () => {
  const { assertCutoverLoad } = await import("../src/modules/legacy-import/cutover-admission-prisma.js");
  const identity = {
    batch_ref: "approved", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
    approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
  };
  const load = { tenantId: "org", batchId: "batch", identity };
  const state = { ...identity, import_batch_id: "batch", phase: "BEFORE_OPEN", operational_mode: "FROZEN_FOR_LOAD",
    t0: "2027-01-01T00:00:00.000Z" };
  let active = 0n;
  const tx = {
    async $executeRaw() {},
    async $queryRaw(query: TemplateStringsArray) {
      return query.join("").includes("admissions") ? [{ active }] : [state];
    },
  } as never;
  const readApproval = async () => load;
  await assertCutoverLoad(tx, "org", "batch", readApproval);
  for (const [tenant, batch] of [["other", "batch"], ["org", "other"]]) {
    await assert.rejects(assertCutoverLoad(tx, tenant!, batch, readApproval), { reason: "cutover_in_progress" });
  }
  for (const mode of ["PREPARING", "OPEN", "FROZEN_FOR_ROLLBACK"]) {
    state.operational_mode = mode;
    await assert.rejects(assertCutoverLoad(tx, "org", "batch", readApproval), { reason: "cutover_in_progress" });
  }
  state.operational_mode = "FROZEN_FOR_LOAD";
  active = 1n;
  await assert.rejects(assertCutoverLoad(tx, "org", "batch", readApproval), { reason: "cutover_in_progress" });
});

test("despacho incerto mantém admissão e ocioso dá baixa", async () => {
  const calls: string[] = [];
  const admission = {
    async begin() { calls.push("begin"); return "id"; },
    async complete() { calls.push("complete"); },
  };
  const dependencies = { admission, repository: { async leaseNextPending() { calls.push("lease"); } } };
  await dispatchNextPendingNfse("org", dependencies as never);
  assert.deepEqual(calls, ["begin", "lease", "complete"]);
  const { runCutoverWork } = await import("../src/modules/legacy-import/cutover-work.js");
  await runCutoverWork("org", "dispatch", async () => "unknown", (result) => result !== "unknown", admission);
  assert.deepEqual(calls, ["begin", "lease", "complete", "begin"]);
});
