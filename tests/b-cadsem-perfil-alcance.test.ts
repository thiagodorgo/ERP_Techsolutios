import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("perfil não é publicado fora do alcance do ator", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository);
  const recipient = await repository.createRecipient({ tenantId: actor.tenantId, yardId: yardB, displayName: "Recebedor", effectiveFrom: new Date("2026-01-01"), paymentAccountRef: "conta", actorId: actor.userId, occurredAt: new Date() });
  await repository.confirmRecipientAccount(actor.tenantId, recipient.id, "conta", actor.userId, new Date());
  await assert.rejects(service.publishYardPayoutProfile(actor, { yardId: yardB, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }] }), { statusCode: 404 });
});
