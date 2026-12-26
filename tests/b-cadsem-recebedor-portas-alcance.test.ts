import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("criação e confirmação de recebedor respeitam alcance do ator", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository);
  await assert.rejects(service.createRecipient(actor, { yardId: yardB, displayName: "Outro", effectiveFrom: "2026-01-01" }), { statusCode: 404 });
  const recipient = await repository.createRecipient({ tenantId: actor.tenantId, yardId: yardB, displayName: "Outro", effectiveFrom: new Date("2026-01-01"), actorId: actor.userId, occurredAt: new Date() });
  await assert.rejects(service.confirmRecipientAccount(actor, recipient.id, "conta"), { statusCode: 404 });
  assert.equal((await repository.findRecipient(actor.tenantId, recipient.id))?.status, "PENDING_ACCOUNT");
});
