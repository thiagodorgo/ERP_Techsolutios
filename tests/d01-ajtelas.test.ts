import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { assertIndividualGrantActor, buildIndividualGrantPolicy } from "../src/modules/core-saas/permissions/individual-grant-policy.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

const now = new Date("2027-01-01T12:00:00Z");
const tracking = "screen:telemetry.rastreamento";
const mileage = "screen:telemetry.quilometragem";

async function authorize(role: Role, permission: string, effect?: "allow" | "deny") {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "fixture-role", key: role } }] },
    // Reproduz papel antigo, anterior à tabela: só as ações estavam persistidas.
    { listPermissionsByRoleId: async () => ["telemetry:read", "field_location:history"].map(key => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => effect ? [{
      effect, permission: { key: permission }, starts_at: new Date(0), expires_at: null, revoked_at: null,
    }] : [] },
    () => now,
    () => ["vehicles", "telemetry", "patios"],
    async () => ({ organizationWide: true }),
  ).resolveForActor({ tenantId: "fixture-tenant", userId: "fixture-user" });
}

for (const role of ["tenant_admin", "manager", "field_dispatcher", "auditor", "finance"] as const) {
  test(`AJ-T28 ${role}: papel antigo recebe padrão, allow individual e deny superior`, async () => {
    for (const screen of [tracking, mileage] as const) {
      const expected = screen === tracking ? role !== "finance" : ["tenant_admin", "manager", "auditor"].includes(role);
      const base = await authorize(role, screen);
      assert.equal(base.permissions.includes(screen), expected, `${role}: ${screen} padrão`);
      const allowed = await authorize(role, screen, "allow");
      assert.ok(allowed.permissions.includes(screen), `${role}: liberação por pessoa`);
      const denied = await authorize(role, screen, "deny");
      assert.ok(!denied.permissions.includes(screen), `${role}: recusa superior ao perfil`);
      const other = screen === tracking ? mileage : tracking;
      assert.equal(allowed.permissions.includes(other), base.permissions.includes(other), "liberação não altera outra tela");
    }
  });
}

for (const [permission, accessMode] of [
  ["screen:registry.financialInstitutions", "view"],
  ["screen:registry.parties", "view"],
  ["screen:registry.customers", "view"],
  ["screen:operations.workOrderCreate", "use"],
] as const) {
  test(`AJ-T03 ${permission}: direitos do concedente produzem política aplicável e revogável`, async () => {
    const actor = { tenantId: "fixture-tenant", userId: "writer", roles: ["tenant_admin"] as const,
      permissions: ROLE_PERMISSIONS.tenant_admin };
    assertIndividualGrantActor(actor, "target", false);
    const policy = buildIndividualGrantPolicy({ tenantId: actor.tenantId, userId: "target", permission,
      effect: "allow", reason: "Concessão de teste", accessMode }, actor, false);
    assert.ok(policy);
    assert.equal(policy.mode, accessMode);
    assert.ok(policy.allow.includes(permission));
    assert.deepEqual(Object.keys(policy).sort(), ["allow", "deny", "mode"]);
    assert.throws(() => assertIndividualGrantActor(actor, actor.userId, false), { reason: "individual_grant_self_forbidden" });
    assert.throws(() => assertIndividualGrantActor({ ...actor, permissions: [] }, "target", false), { reason: "individual_grant_role_required" });
    const grant = { effect: "allow", permission: { key: permission }, access_policy: policy,
      starts_at: new Date(0), expires_at: null, revoked_at: null as Date | null };
    const resolver = new PersistentAuthorizationService(
      { listByUserForTenant: async () => [{ role: { id: "target-role", key: "legacy_unit_manager" } }] },
      { listPermissionsByRoleId: async () => [] },
      { findStatusForTenant: async () => ({ status: "active" }) },
      { listByUserForTenant: async () => [grant] }, () => now,
    );
    const target = { tenantId: actor.tenantId, userId: "target" };
    const effective = await resolver.resolveForActor(target);
    for (const key of policy.allow) assert.ok(effective.permissions.includes(key), key);
    for (const key of policy.deny) assert.ok(!effective.permissions.includes(key), key);
    grant.revoked_at = now;
    const restored = await resolver.resolveForActor(target);
    for (const key of policy.allow) assert.ok(!restored.permissions.includes(key), `revogação retira ${key}`);
  });
}
