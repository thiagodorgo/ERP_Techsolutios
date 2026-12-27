import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardId = "00000000-0000-4000-8000-000000000003";
test.before(async () => { await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] }); });

test("recebedor nasce com vigência explícita", async () => {
  const service = new PayoutService(new InMemoryPayoutRepository());
  await assert.rejects(service.createRecipient(actor, { yardId, displayName: "Recebedor" }), { reason: "payout_recipient_vigency_required", statusCode: 422 });
  const recipient = await service.createRecipient(actor, { yardId, displayName: "Recebedor", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01T00:00:00Z" });
  assert.equal(recipient.effectiveFrom?.toISOString(), "2026-01-01T00:00:00.000Z");
});
