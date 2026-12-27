import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("lista recebedores duplicados antigos somente no alcance e no mesmo pátio", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryPayoutRepository();
  const base = { tenantId: actor.tenantId, displayName: "Duplicado", effectiveFrom: new Date("2026-01-01"), actorId: actor.userId, occurredAt: new Date() };
  const first = await repository.createRecipient({ ...base, yardId: yardA });
  const second = await repository.createRecipient({ ...base, yardId: yardA });
  await repository.createRecipient({ ...base, yardId: yardB });
  await repository.createRecipient({ ...base, yardId: yardA, displayName: "Único" });
  const rows = await new PayoutService(repository).listDuplicateRecipients(actor);
  assert.deepEqual(new Set(rows.map((row) => row.id)), new Set([first.id, second.id]));
});
