import assert from "node:assert/strict";
import test from "node:test";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";

test("referencia historica retorna somente identificador correspondente", async () => {
  const rows = [{ id: "i1" }, { id: "i2" }];
  const tx = { $executeRaw: async () => 1, legacyImportIssue: { findMany: async () => rows },
    $queryRaw: async () => [{ issue_id: "i1", record_id: "r1" }] };
  const repo = new PrismaLegacyImportIssueRepository({ $transaction: async (fn: (value: typeof tx) => unknown) => fn(tx) } as never);
  const result = await repo.list("tenant", {});
  assert.deepEqual(result.map((item) => item.archiveRecordId), ["r1", null]);
});
