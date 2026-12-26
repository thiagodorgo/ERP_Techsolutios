import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };
test("nome arquivado libera nome para uma política nova", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const service = new CommissionService(new InMemoryCommissionRepository());
  const input = { name: "Política", scope: "tenant", vertical: "field_services", effectiveFrom: "2026-01-01" };
  await service.createPolicy(actor, { ...input, status: "archived" });
  assert.equal((await service.createPolicy(actor, input)).status, "draft");
});
