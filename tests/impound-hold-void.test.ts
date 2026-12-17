import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  M01_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
  resolvePermissionsForRoles,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { canAccessRequiredYard, resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const M01_KEYS = ["impound:hold", "impound:void", "release:revert"] as const;
const ADMINS = ["super_admin", "platform_admin", "tenant_admin"] as const satisfies readonly Role[];

function persistent(roles: readonly Role[], grants: readonly string[] = []) {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => roles.map((key) => ({ role: { id: `role-${key}`, key } })) },
    { listPermissionsByRoleId: async (id: string) => (ROLE_PERMISSIONS[id.slice(5) as Role] ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants.map((key) => ({ effect: "allow" as const, starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key } })) },
    () => new Date("2026-12-16T12:00:00Z"),
  );
}

test("T-11 born-block M01 usa o mesmo efetivo em memoria e no login", async () => {
  assert.deepEqual([...M01_ADMIN_BORN_BLOCKED].sort(), [...M01_KEYS].sort());
  for (const role of ADMINS) {
    for (const roles of [[role], [role, "manager"]] as const) {
      const memory = resolvePermissionsForRoles(roles);
      const login = await persistent(roles, M01_KEYS).resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
      for (const key of M01_KEYS) {
        assert.equal(memory.includes(key), false, `${roles.join("+")} memoria conserva ${key}`);
        assert.equal(login.permissions.includes(key), false, `${roles.join("+")} login conserva ${key}`);
      }
    }
  }
  for (const role of ["manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const) {
    const login = await persistent([role]).resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
    assert.equal(login.permissions.includes("impound:hold"), true, `${role} sem hold`);
  }
});

test("T-08 escopo YARD nao e ampliado por autoridade coincidente", () => {
  const yardA = randomUUID();
  const yardB = randomUUID();
  const authority = randomUUID();
  const scope = resolveUserAccessScope([
    { type: "YARD", resourceId: yardA },
    { type: "AUTHORITY", resourceId: authority },
  ]);
  assert.equal(canAccessRequiredYard(scope, yardA), true);
  assert.equal(canAccessRequiredYard(scope, yardB), false);
  assert.equal(canAccessRequiredYard(scope, undefined), false);
  assert.equal(canAccessRequiredYard(resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]), yardB), true);
});
