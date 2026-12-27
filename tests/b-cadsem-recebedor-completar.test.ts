import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardId = "00000000-0000-4000-8000-000000000003";
test("financeiro completa vigência histórica antes de confirmar", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
  const repository = new InMemoryPayoutRepository();
  const historic = await repository.createRecipient({ tenantId: actor.tenantId, yardId, displayName: "Histórico", actorId: actor.userId, occurredAt: new Date() });
  const service = new PayoutService(repository);
  await service.updateRecipientVigency(actor, historic.id, "2026-01-01");
  const active = await service.confirmRecipientAccount(actor, historic.id, "conta");
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.effectiveFrom?.toISOString(), "2026-01-01T00:00:00.000Z");
  await assert.rejects(service.updateRecipientVigency(actor, historic.id, "2026-02-01"), { statusCode: 404, reason: "recipient_not_found" });
  await assert.rejects(service.updateRecipientVigency(actor, historic.id, "inválida"), { statusCode: 422, reason: "payout_recipient_vigency_required" });
});

test("confirmar recebedor antigo completa a vigência somente com conta válida", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository, () => new Date(), {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; },
  });
  const historic = await repository.createRecipient({ tenantId: actor.tenantId, yardId, displayName: "Sem conta", actorId: actor.userId, occurredAt: new Date() });

  await assert.rejects(service.confirmRecipientAccountInYard(actor, yardId, historic.id, undefined, "2026-01-01"), { statusCode: 422, reason: "payment_account_required" });
  assert.deepEqual(await repository.findRecipient(actor.tenantId, historic.id), historic);
  const active = await service.confirmRecipientAccountInYard(actor, yardId, historic.id, "conta-opaca", "2026-01-01");
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.effectiveFrom?.toISOString(), "2026-01-01T00:00:00.000Z");
});
