import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("completação não altera recebedor fora do alcance", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryPayoutRepository();
  const historic = await repository.createRecipient({ tenantId: actor.tenantId, yardId: yardB, displayName: "Histórico", effectiveFrom: undefined as unknown as Date, actorId: actor.userId, occurredAt: new Date() });
  const service = new PayoutService(repository);
  await assert.rejects(service.updateRecipientVigency(actor, historic.id, "2026-01-01"), { statusCode: 404, reason: "recipient_not_found" });
  assert.equal((await repository.findRecipient(actor.tenantId, historic.id))?.effectiveFrom, undefined);
});
