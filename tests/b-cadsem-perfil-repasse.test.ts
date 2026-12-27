import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yard = "00000000-0000-4000-8000-000000000003";
const otherYard = "00000000-0000-4000-8000-000000000004";

test("perfil exige recebedor confirmado do mesmo pátio", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository);
  const other = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: otherYard, displayName: "Outro", paymentAccountRef: "account" });
  await service.confirmRecipientAccount(actor, other.id);
  const pending = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: "Pendente", paymentAccountRef: "conta-sintetica" });
  const valid = await service.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: "Confirmado", paymentAccountRef: "account" });
  await service.confirmRecipientAccount(actor, valid.id);
  const publish = (recipientId: string) => service.publishYardPayoutProfile(actor, { yardId: yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId, percentage: "100" }] });
  await assert.rejects(publish(other.id), { reason: "payout_share_recipient_out_of_yard", statusCode: 422 });
  assert.equal(await repository.findActiveYardPayoutProfile(actor.tenantId, yard), null);
  const active = await publish(valid.id);
  assert.equal(active.shares[0].recipientId, valid.id);
  await assert.rejects(publish(other.id), { reason: "payout_share_recipient_out_of_yard", statusCode: 422 });
  await assert.rejects(publish(pending.id), { reason: "payout_share_recipient_not_confirmed", statusCode: 422 });
  assert.deepEqual(await repository.findActiveYardPayoutProfile(actor.tenantId, yard), active);
});
