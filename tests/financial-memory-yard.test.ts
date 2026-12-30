import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import {
  createDefaultFinancialAccountService, createMemoryFinancialAccountService, resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  createDefaultFinancialEntryService, getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests,
} from "../src/modules/financial-entries/financial-entry.service.js";

test("P-1209-MEMORIA-SEM-PATIO: contas e extrato padrão seguem o pátio do ator", async () => {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["finance"], permissions: ["financial_entries:read"] };
  const [north, south] = [randomUUID(), randomUUID()];
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({
    tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId,
    scopes: [{ scopeType: "YARD", resourceId: north }],
  });
  try {
    const seeds = createMemoryFinancialAccountService();
    const shared = await seeds.create(actor, { name: "Conta compartilhada", opening_balance: 100 });
    const remote = await seeds.create(actor, { name: "Conta do Sul", opening_balance: 200 });
    await seeds.replaceYards(actor, shared.id, { yard_ids: [north, south] });
    await seeds.replaceYards(actor, remote.id, { yard_ids: [south] });
    const entries = getMemoryFinancialEntryRepositoryForTests();
    const occurredAt = new Date("2026-05-03T15:00:00.000Z");
    for (const [yardId, amount] of [[north, 30], [south, 45], [undefined, 70]] as const) {
      await entries.create({
        tenantId: actor.tenantId, accountId: shared.id, yardId, direction: "in", amount,
        currency: "BRL", paymentMethod: "pix", occurredAt, competencia: "2026-05",
      });
    }

    const accounts = await (await createDefaultFinancialAccountService()).list(actor, {});
    assert.deepEqual(accounts.items.map((account) => account.name), ["Conta compartilhada"]);
    assert.deepEqual(accounts.items[0]?.yardIds, [north]);
    assert.equal(accounts.items[0]?.openingBalance, null);
    const service = await createDefaultFinancialEntryService();
    const statement = await service.statement(actor, shared.id, {});
    assert.deepEqual(statement.items.map((item) => item.entry.amount), [30]);
    assert.equal(statement.consolidated, false);
    assert.equal(statement.accountBalanceCents, null);
    assert.equal(statement.items[0]?.saldoCorrenteCents, null);
    assert.equal((await service.balance(actor, shared.id)).balance, null);
  } finally {
    await scopes.replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [] });
  }
});

