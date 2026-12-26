import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("lista recebedores antigos sem vigência só no alcance", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryPayoutRepository();
  const historic = { tenantId: actor.tenantId, displayName: "Histórico", effectiveFrom: undefined as unknown as Date, actorId: actor.userId, occurredAt: new Date() };
  const first = await repository.createRecipient({ ...historic, yardId: yardA });
  await repository.createRecipient({ ...historic, yardId: yardB });
  await repository.createRecipient({ ...historic, yardId: yardA, effectiveFrom: new Date("2026-01-01") });
  const rows = await new PayoutService(repository).listRecipientsMissingVigency(actor);
  assert.deepEqual(rows.map((row) => row.id), [first.id]);
});
