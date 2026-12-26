import assert from "node:assert/strict";
import test from "node:test";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] };
const input = { name: "Política", vertical: "field_services", effectiveFrom: "2026-01-01", rules: [] };
test.beforeEach(async () => {
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
});

test("política exige escopo explícito", async () => {
  const service = new CommissionService(new InMemoryCommissionRepository());
  await assert.rejects(service.createPolicy(actor, input), { reason: "policy_scope_incomplete", statusCode: 422 });
  await assert.rejects(service.createPolicy(actor, { ...input, scope: "yard" }), { reason: "policy_scope_incomplete", statusCode: 422 });
  assert.equal((await service.createPolicy(actor, { ...input, scope: "tenant" })).scope, "tenant");
});

test("política exige vertical e vigência declaradas", async () => {
  const service = new CommissionService(new InMemoryCommissionRepository());
  await assert.rejects(service.createPolicy(actor, { ...input, scope: "tenant", vertical: undefined }), { reason: "policy_vertical_required", statusCode: 422 });
  await assert.rejects(service.createPolicy(actor, { ...input, scope: "tenant", effectiveFrom: undefined }), { reason: "policy_vigency_required", statusCode: 422 });
});

test("política de pátio inacessível não é criada", async () => {
  const service = new CommissionService(new InMemoryCommissionRepository());
  await assert.rejects(service.createPolicy(actor, { ...input, scope: "yard", yardId: "00000000-0000-4000-8000-000000000003" }), { reason: "policy_yard_not_found", statusCode: 404 });
});

test("nome é único entre políticas não arquivadas", async () => {
  const service = new CommissionService(new InMemoryCommissionRepository());
  await service.createPolicy(actor, { ...input, scope: "tenant" });
  await assert.rejects(service.createPolicy(actor, { ...input, scope: "tenant" }), { reason: "policy_name_exists", statusCode: 409 });
  await service.createPolicy(actor, { ...input, scope: "tenant", status: "archived" });
});

test("política de pátio acessível persiste o pátio", async () => {
  const yardId = "abcdef00-0000-4000-8000-000000000004";
  const repository = new InMemoryCommissionRepository();
  repository.registerPolicyYardForTests(actor.tenantId, yardId);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
  const service = new CommissionService(repository);
  assert.equal((await service.createPolicy(actor, { ...input, scope: "yard", yardId: yardId.toUpperCase() })).yardId, yardId);
});

test("pátio existente fora do alcance e pátio de outra organização retornam 404", async () => {
  const ownYard = "00000000-0000-4000-8000-000000000005";
  const otherYard = "00000000-0000-4000-8000-000000000006";
  const foreignYard = "00000000-0000-4000-8000-000000000007";
  const repository = new InMemoryCommissionRepository();
  repository.registerPolicyYardForTests(actor.tenantId, otherYard);
  repository.registerPolicyYardForTests("00000000-0000-4000-8000-000000000008", foreignYard);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD", resourceId: ownYard }] });
  const service = new CommissionService(repository);
  for (const yardId of [otherYard, foreignYard]) {
    await assert.rejects(service.createPolicy(actor, { ...input, scope: "yard", yardId }), { statusCode: 404, reason: "policy_yard_not_found" });
  }
  assert.equal((await repository.listPolicies({ tenantId: actor.tenantId, limit: 100, offset: 0 })).total, 0);
});
