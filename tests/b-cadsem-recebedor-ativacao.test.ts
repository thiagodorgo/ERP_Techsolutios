import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardId = "00000000-0000-4000-8000-000000000003";
test.before(async () => { await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] }); });
test("recebedor antigo sem vigência não pode ser ativado", async () => {
  class LegacyRepository extends InMemoryPayoutRepository {
    override async findRecipient(tenantId: string, recipientId: string) {
      const row = await super.findRecipient(tenantId, recipientId);
      return row && { ...row, effectiveFrom: undefined };
    }
  }
  const repository = new LegacyRepository();
  const service = new PayoutService(repository);
  const recipient = await service.createRecipient(actor, { yardId, displayName: "Histórico", paymentAccountRef: "conta-sintetica", effectiveFrom: "2026-01-01" });
  await assert.rejects(service.confirmRecipientAccount(actor, recipient.id, "conta"), { reason: "payout_recipient_vigency_required", statusCode: 422 });
});
