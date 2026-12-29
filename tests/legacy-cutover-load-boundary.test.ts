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
  let writes = 0;
  const tx = {
    async $executeRaw() {},
    async $queryRaw(query: TemplateStringsArray) {
      return query.join("").includes("legacy_cutover_admissions") ? [{ active: 0n }] : [{
        ...identity, import_batch_id: "batch", phase: "BEFORE_OPEN", operational_mode: "FROZEN_FOR_LOAD",
        t0: "2027-01-01T00:00:00.000Z",
      }];
    },
    legacyImportBatch: { async findFirst() { writes++; throw new Error("reached_batch"); } },
  };
  const target = createPrismaLegacyImportRunTarget({
    async $transaction(work: (tx: unknown) => unknown) { return work(tx); },
  } as never, approval, async () => approved ? approval : undefined);
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), /reached_batch/);
  approved = false;
  await assert.rejects(target.repository.acquireLeaseForBatch!("org", "batch"), { reason: "cutover_in_progress" });
  assert.equal(writes, 1);
});

test("a autorização da carga é específica do comando e da organização", async () => {
  const port = { async begin() { return undefined; }, async complete() {} };
  const handler = createCutoverHttpGuard(port, async (tenantId: string) => tenantId === approval.tenantId);
  for (const [tenantId, method, path, result] of [
    ["org", "POST", "/legacy-import/run", "next"],
    ["other", "POST", "/legacy-import/run", "blocked"],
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
