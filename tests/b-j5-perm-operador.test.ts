import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

test("B-J5-PERM CA-2: conjunto de papéis com charging:entry_items é o decidido", () => {
  const expected = ["super_admin", "platform_admin", "tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_operator", "legacy_release_operator"].sort();
  const actual = DEFAULT_ROLES.filter((role) => ROLE_PERMISSIONS[role].includes("charging:entry_items" as never)).sort();
  assert.deepEqual(actual, expected);
  assert.ok(ROLE_PERMISSIONS.legacy_yard_operator.includes("charging:read"));
  assert.ok(!ROLE_PERMISSIONS.legacy_yard_operator.includes("charging:create"));
  assert.ok(!ROLE_PERMISSIONS.legacy_yard_operator.includes("charging:settle"));
});
