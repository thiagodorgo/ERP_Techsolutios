import assert from "node:assert/strict";
import test from "node:test";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };
test("alcance de um pátio não permite criar política para toda a empresa", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: "00000000-0000-4000-8000-000000000003" }] });
  const repository = new InMemoryCommissionRepository();
  const service = new CommissionService(repository);
  await assert.rejects(service.createPolicy(actor, { name: "Empresa", scope: "tenant", vertical: "field_services", effectiveFrom: "2026-01-01" }), { statusCode: 404, reason: "policy_scope_not_found" });
  assert.equal((await repository.listPolicies({ tenantId: actor.tenantId, limit: 100, offset: 0 })).total, 0);
});
