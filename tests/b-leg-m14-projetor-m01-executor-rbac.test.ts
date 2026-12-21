import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ADMIN_EXPLICIT_GRANTS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";

const KEY = "legacy_import:run";

test("M14-PROJ-M01 T-13b: catálogo e censo concedem a exceção nominal ao tenant_admin", () => {
  const tenant = ROLE_PERMISSIONS.tenant_admin as readonly string[];
  assert.equal(PERMISSION_CATALOG.filter((key) => key === KEY).length, 1);
  assert.equal(PERMISSION_CATALOG.indexOf(KEY), PERMISSION_CATALOG.indexOf("legacy_import:write") + 1);
  assert.equal(tenant.filter((key) => key === KEY).length, 1);
  assert.equal(tenant.indexOf(KEY), tenant.indexOf("legacy_import:write") + 1);
  for (const role of ["operator", "manager", "finance", "auditor", "field_technician", "super_admin", "platform_admin"] as const) {
    assert.equal((ROLE_PERMISSIONS[role] as readonly string[]).includes(KEY), false, `${role} não recebe ${KEY}`);
  }
  assert.equal(tenant.some((key) => key.startsWith("platform:")), false);
  assert.equal((ROLE_PERMISSIONS.super_admin as readonly string[]).includes("platform:legacy-import:run"), true);
  assert.equal((ROLE_PERMISSIONS.platform_admin as readonly string[]).includes("platform:legacy-import:run"), true);
  assert.deepEqual(
    ADMIN_EXPLICIT_GRANTS.filter((grant) => grant.permission === KEY),
    [{ permission: KEY, roles: ["tenant_admin"], decisionRef: "decisoes-dono.md:2000" }],
  );

  const census = JSON.parse(
    readFileSync(
      new URL("./fixtures/census-contracts/rbac/changes/b-leg-m14-projetor-m01-executor-rbac.json", import.meta.url),
      "utf8",
    ),
  ) as { operations: unknown[] };
  assert.deepEqual(census.operations, [
    { kind: "grant", role: "tenant_admin", permission: KEY, after: "legacy_import:write" },
    { kind: "catalog-only", key: KEY, after: "legacy_import:write" },
  ]);
});
