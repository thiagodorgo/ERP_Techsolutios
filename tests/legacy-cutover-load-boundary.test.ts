import assert from "node:assert/strict";
import test from "node:test";
import { createCutoverHttpGuard } from "../src/modules/legacy-import/cutover-work.js";

const identity = {
  batch_ref: "fixture", snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const approval = { tenantId: "org", batchId: "batch", identity };

test("carga e retomada verificam novamente a aprovação a cada unidade", async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { createPrismaLegacyImportRunTarget } = await import("../src/modules/legacy-import/legacy-import-run-prisma.js");
  let approved = true;
  const calls: string[] = [];
  const policy = {
    ...identity, import_batch_id: "batch", phase: "BEFORE_OPEN", operational_mode: "FROZEN_FOR_LOAD",
    t0: "2027-01-01T00:00:00.000Z",
  };
  let writes = 0;
  const tx = {
    async $executeRaw(query: TemplateStringsArray) {
      if (query.join("").includes("set_config")) return;
      assert.match(query.join(""), /pg_advisory_xact_lock_shared\(/);
      calls.push("lock");
    },
    async $queryRaw(query: TemplateStringsArray) {
      if (query.join("").includes("legacy_cutover_admissions")) {
        calls.push("drain");
        return [{ active: 0n }];
      }
      calls.push("policy");
      return [policy];
    },
    legacyImportBatch: { async findFirst() { writes++; throw new Error("reached_batch"); } },
  };
  const target = createPrismaLegacyImportRunTarget({
    async $transaction(work: (tx: unknown) => unknown) { return work(tx); },
  } as never, async (executor, tenantId, batchId) => {
    assert.equal(executor, tx);
    assert.equal(tenantId, "org");
    assert.equal(batchId, "batch");
    calls.push("approval");
    return approved ? approval : undefined;
  });
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), /reached_batch/);
  approved = false;
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), { reason: "cutover_in_progress" });
  assert.equal(writes, 1);
  assert.deepEqual(calls, ["lock", "policy", "approval", "drain", "lock", "policy", "approval"]);

  approved = true;
  policy.operational_mode = "FROZEN_FOR_ROLLBACK";
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), { reason: "cutover_in_progress" });
  policy.operational_mode = "FROZEN_FOR_LOAD";
  policy.import_batch_id = "another-batch";
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), { reason: "cutover_in_progress" });
  assert.equal(writes, 1);
});

test("na virada, só a porta exata da carga chega ao alvo, que confere lote, fase e aprovação; vizinhas são recusadas", async () => {
  const port = { async begin() { return undefined; }, async complete() {} };
  const handler = createCutoverHttpGuard(port);
  for (const [tenantId, method, path, result] of [
    // A carga exata segue para o alvo: acquireLeaseForBatch recusa fase, lote ou aprovação errados (casos acima).
    ["org", "POST", "/legacy-import/run", "next"],
    ["other", "POST", "/legacy-import/run", "next"],
    ["org", "PATCH", "/legacy-import/run", "blocked"],
    ["org", "POST", "/legacy-import/run/other", "blocked"],
  ] as const) {
    let observed: string | undefined;
    await handler({ actor: { tenantId }, method, path } as never, {
      status(code: number) { assert.equal(code, 409); return this; },
      json() { observed = "blocked"; },
    } as never, (error) => {
      if (error) throw error;
      observed = "next";
    });
    assert.equal(observed, result);
  }
});

test("a porta da carga, solta no HTTP, não cria lote novo no alvo em nenhuma fase da virada", async () => {
  process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
  const { createPrismaLegacyImportRunTarget } = await import("../src/modules/legacy-import/legacy-import-run-prisma.js");
  const input = {
    sourceSnapshot: identity.snapshot_sha256, extractorVersion: "v1", transformerVersion: "v2", dictionaryVersion: "v1",
    scope: "full", yardSelection: { sourceSystem: "legacy", yardIds: ["1"] },
  } as never;
  for (const mode of ["PREPARING", "FROZEN_FOR_LOAD", "OPEN", "FROZEN_FOR_ROLLBACK"]) {
    let writes = 0;
    const target = createPrismaLegacyImportRunTarget({
      async $transaction(work: (tx: unknown) => unknown) {
        return work({
          async $executeRaw() { return 1; },
          async $queryRaw(query: TemplateStringsArray) {
            if (query.join("").includes("legacy_cutover_admissions")) return [{ active: 0n }];
            return [{
              ...identity, import_batch_id: "batch", operational_mode: mode,
              phase: mode === "OPEN" || mode === "FROZEN_FOR_ROLLBACK" ? "AFTER_OPEN" : "BEFORE_OPEN",
              t0: mode === "PREPARING" ? null : "2027-01-01T00:00:00.000Z",
            }];
          },
          legacyImportBatch: { async create() { writes++; throw new Error("reached_batch"); }, async findMany() { return []; } },
        });
      },
    } as never, async () => approval);
    await assert.rejects(target.repository.createBatchAndAcquireLease!("org", input), { reason: "cutover_in_progress" }, mode);
    assert.equal(writes, 0, mode);
  }
});
