import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import {
  createDefaultFinancialAccountService, createMemoryFinancialAccountService, getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";

test("P-1209 memória: edição de vínculos preserva o pátio fora do recorte", async () => {
  resetFinancialAccountRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["finance"], permissions: ["financial_accounts:update"] };
  const [north, south] = [randomUUID(), randomUUID()];
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({
    tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId,
    scopes: [{ scopeType: "YARD", resourceId: north }],
  });
  try {
    const setup = createMemoryFinancialAccountService();
    const account = await setup.create(actor, { name: "Conta de dois pátios" });
    await setup.replaceYards(actor, account.id, { yard_ids: [north, south] });
    const service = await createDefaultFinancialAccountService();
    const response = await service.replaceYards(actor, account.id, { yard_ids: [] });
    const links = await getMemoryFinancialAccountRepositoryForTests().linkedYardsByAccount(actor.tenantId, [account.id]);
    assert.deepEqual(links.get(account.id), [south], "preserva o vínculo de outro pátio");
    assert.deepEqual(response.yardIds, []);
    assert.equal(response.hasMoreYards, true);
  } finally {
    await scopes.replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [] });
  }
});

