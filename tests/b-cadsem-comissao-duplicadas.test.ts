import assert from "node:assert/strict";
import test from "node:test";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };
const yardA = "00000000-0000-4000-8000-000000000003", yardB = "00000000-0000-4000-8000-000000000004";
test("lista políticas duplicadas antigas preserva alcance", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardA }] });
  const repository = new InMemoryCommissionRepository();
  const base = { tenantId: actor.tenantId, scope: "yard", vertical: "field_services", status: "active" as const, effectiveFrom: new Date("2026-01-01"), version: 1, rules: [] };
  const visible = await repository.createPolicy({ ...base, yardId: yardA, name: "Duplicada" });
  const visible2 = await repository.createPolicy({ ...base, yardId: yardA, name: "Duplicada" });
  await repository.createPolicy({ ...base, yardId: yardB, name: "Duplicada" });
  await repository.createPolicy({ ...base, yardId: yardA, name: "Única" });
  const result = await new CommissionService(repository).listPolicies(actor, { duplicates: "true" });
  assert.deepEqual(new Set(result.items.map((policy) => policy.id)), new Set([visible.id, visible2.id]));
  assert.equal(result.total, 2);
});
