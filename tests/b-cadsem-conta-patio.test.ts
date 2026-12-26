import assert from "node:assert/strict";
import test from "node:test";
import { PrismaFinancialAccountRepository } from "../src/modules/financial-accounts/financial-account-prisma.repository.js";

test("F16 não desativa conta usada por pátio ativo", async () => {
  let changed = false;
  const tx = {
    $queryRaw: async () => [{ id: "account" }],
    yard: { findFirst: async () => ({ id: "yard" }) },
    financialAccount: { updateManyAndReturn: async () => { changed = true; return []; } },
  };
  const repo = new PrismaFinancialAccountRepository(tx as never);
  await assert.rejects(() => repo.softDelete("tenant", "account"), (error: any) => error.statusCode === 409 && error.reason === "account_in_use_by_yard");
  assert.equal(changed, false);
});
