import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaEmailChangeRepository } from "../src/modules/auth/repositories/email-change.repository.js";

test("confirmação inválida não altera usuário nem revoga sessões", async () => {
  const operations: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [],
    user: { updateMany: async () => { operations.push("user"); return { count: 1 }; } },
    authSession: { updateMany: async () => { operations.push("sessions"); return { count: 1 }; } },
    auditLog: { create: async () => { operations.push("audit"); } },
  };
  const client = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const repo = new PrismaEmailChangeRepository(client as never);
  assert.equal(await repo.confirm({ tenantId: "00000000-0000-4000-8000-000000000001", tokenHash: "x".repeat(64), now: new Date() }), false);
  assert.deepEqual(operations, []);
});
