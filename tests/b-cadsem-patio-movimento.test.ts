import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";

for (const movement of ["cash", "charge", "settlement"] as const) test(`F16 não remove conta de pátio com ${movement}`, async () => {
  const tenantId = randomUUID(), yardId = randomUUID(), userId = randomUUID(), accountId = randomUUID();
  const tx: any = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      if (sql.includes("FROM yards") && sql.includes("FOR NO KEY UPDATE")) return [{ id: yardId, branch_id: randomUUID(), financial_account_id: accountId }];
      if (sql.includes("FROM users")) return [{ id: userId }];
      return [];
    },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null }] },
    user: { findFirst: async () => ({ branch_id: null }) },
    financialCashSession: { findFirst: async () => movement === "cash" ? ({ id: randomUUID() }) : null },
    processCharge: { findFirst: async () => movement === "charge" ? ({ id: randomUUID() }) : null },
    financialEntry: { findFirst: async () => movement === "settlement" ? ({ id: randomUUID() }) : null },
    yard: { updateManyAndReturn: async () => { throw new Error("gravou pátio"); } },
  };
  const client = { $transaction: async (fn: any) => fn(tx) };
  const repository = new RlsPrismaYardRepository(client as never);
  await assert.rejects(() => repository.updateYard({ tenantId, yardId, financialAccountId: null, accountLink: { actorUserId: userId, confirmShared: false } }), (error: any) => error.reason === "yard_account_in_use");
});
