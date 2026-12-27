import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { PrismaFinancialCashSessionUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import { FinancialCashSessionService } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

test("balcão recusa abertura se vínculo mudou entre leitura e transação", async () => {
  const tenantId = randomUUID(), yardId = randomUUID(), userId = randomUUID(), accountId = randomUUID();
  let reads = 0, created = false;
  const tx: any = {
    canAccessYard: async () => true,
    findYardForCounter: async () => ({ name: "Pátio", financialAccountId: ++reads === 1 ? accountId : null }),
    findAccountForCounter: async () => ({ name: "Conta", isActive: true }),
    findLinkedAccount: async () => ({ isActive: true }),
    findCurrent: async () => undefined,
    create: async () => { created = true; return {}; },
  };
  const uow: any = { run: async (_tenant: string, work: any) => work(tx) };
  const service = new YardCashSessionService(uow, new FinancialCashSessionService(uow));
  await assert.rejects(() => service.open({ tenantId, userId } as never, { yard_id: yardId, opening_amount: 0 }), { statusCode: 409 });
  assert.equal(created, false);
});

for (const movement of ["cash", "charge", "settlement"] as const) test(`F16 não remove conta de pátio com ${movement}`, async () => {
  const tenantId = randomUUID(), yardId = randomUUID(), userId = randomUUID(), accountId = randomUUID();
  let accountLocked = false;
  const tx: any = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      if (sql.includes("FROM yards") && sql.includes("FOR NO KEY UPDATE")) return [{ id: yardId, branch_id: randomUUID(), financial_account_id: accountId }];
      if (sql.includes("FROM users")) return [{ id: userId }];
      if (sql.includes("FROM financial_accounts") && sql.includes("FOR NO KEY UPDATE")) { accountLocked = true; return [{ id: accountId }]; }
      return [];
    },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null }] },
    user: { findFirst: async () => ({ branch_id: null }) },
    financialCashSession: { findFirst: async () => { assert.equal(accountLocked, true, "conta deve estar travada antes de verificar movimentos"); return movement === "cash" ? ({ id: randomUUID() }) : null; } },
    processCharge: { findFirst: async () => movement === "charge" ? ({ id: randomUUID() }) : null },
    financialEntry: { findFirst: async () => movement === "settlement" ? ({ id: randomUUID() }) : null },
    yard: { updateManyAndReturn: async () => { throw new Error("gravou pátio"); } },
  };
  const client = { $transaction: async (fn: any) => fn(tx) };
  const repository = new RlsPrismaYardRepository(client as never);
  await assert.rejects(() => repository.updateYard({ tenantId, yardId, financialAccountId: null, accountLink: { actorUserId: userId, confirmShared: false } }), (error: any) => error.reason === "yard_account_in_use");
});

for (const additional of [false, true]) test(`caixa genérico relê vínculos após as travas: adicional ${additional}`, async () => {
  const tenantId = randomUUID(), yardId = randomUUID(), accountId = randomUUID();
  const calls: string[] = [];
  const tx: any = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join('?');
      if (sql.includes('cash-yard yard-lock')) { calls.push('yard'); return [{ id: yardId }]; }
      if (sql.includes('cash-yard account-lock')) { calls.push('account'); return [{ id: accountId }]; }
      if (sql.includes('financial_account_yards')) {
        calls.push('links');
        assert.deepEqual(calls, ['yard', 'account', 'links']);
        return additional ? [{ yard_id: yardId }] : [];
      }
      throw new Error(`consulta inesperada: ${sql}`);
    },
    financialAccount: { findFirst: async () => ({ is_active: true }) },
  };
  const client: any = { $transaction: async (work: any) => work(tx) };
  const uow = new PrismaFinancialCashSessionUow(client);
  const result = await uow.run(tenantId, (ctx) => ctx.findLinkedAccount(tenantId, accountId, yardId));
  assert.deepEqual(result, additional ? { isActive: true } : undefined);
  assert.deepEqual(calls, ['yard', 'account', 'links']);
});
