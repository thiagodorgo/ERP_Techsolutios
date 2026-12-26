import assert from "node:assert/strict";
import test from "node:test";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };
test("lista políticas históricas incompletas sem afetar as completas", async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const repository = new InMemoryCommissionRepository();
  const base = { tenantId: actor.tenantId, vertical: "field_services", status: "draft" as const, effectiveFrom: new Date("2026-01-01"), version: 1, rules: [] };
  const incomplete = await repository.createPolicy({ ...base, name: "Antiga", scope: "yard" });
  await repository.createPolicy({ ...base, name: "Completa", scope: "tenant" });
  await repository.createPolicy({ ...base, name: "Motor", scope: "engine" });
  const result = await new CommissionService(repository).listPolicies(actor, { incomplete: "true" });
  assert.deepEqual(result.items.map((row) => row.id), [incomplete.id]);
});
