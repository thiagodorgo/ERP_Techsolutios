import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";

const operators = ["operator", "legacy_yard_operator"] as const;
const managers = ["legacy_release_operator", "legacy_unit_authority_manager", "legacy_unit_manager", "legacy_yard_supervisor"];
const admins = ["platform_admin", "super_admin", "tenant_admin"];
const expected = {
  "impound:yard_checklist_create": ["field_technician", ...managers, ...admins, ...operators],
  "checklist_runs:acknowledge": ["field_technician", "technician", ...admins, ...operators],
  "checklist_runs:update": ["field_technician", "technician", ...managers, ...admins, ...operators],
  "checklist_runs:complete": ["field_technician", "technician", "manager", ...managers, ...admins, ...operators],
} as const;

test("D01-G1: concessões exatas dos dois operadores, demais perfis preservados", () => {
  for (const [permission, roles] of Object.entries(expected)) {
    const actual = Object.entries(ROLE_PERMISSIONS)
      .filter(([, keys]) => (keys as readonly string[]).includes(permission)).map(([role]) => role).sort();
    assert.deepEqual(actual, [...roles].sort(), permission);
  }
});

for (const role of operators) {
  test(`D01-G2: ${role} conserva negação individual em cada concessão`, async () => {
    for (const permission of Object.keys(expected)) {
      const service = new PersistentAuthorizationService(
        { listByUserForTenant: async () => [{ role: { id: "role-test", key: role } }] },
        { listPermissionsByRoleId: async () => ROLE_PERMISSIONS[role as Role].map((key) => ({ permission: { key } })) },
        { findStatusForTenant: async () => ({ status: "active" }) },
        { listByUserForTenant: async () => [{ effect: "deny", starts_at: new Date("2026-01-01T00:00:00Z"), expires_at: null, revoked_at: null, permission: { key: permission } }] },
        () => new Date("2027-01-01T12:00:00Z"),
      );
      const result = await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
      assert.ok(result);
      assert.equal(result.permissions.includes(permission as never), false, permission);
      assert.ok(result.deniedPermissions.includes(permission as never), permission);
      assert.ok(result.permissions.includes("impound:read"));
      assert.ok(result.permissions.includes("impound:receive"));
    }
  });
}
