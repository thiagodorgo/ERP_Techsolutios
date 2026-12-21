import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const KEY = "platform:legacy-import:run";

test("M14-PROJ-M01 T-13b: catálogo e censo concedem a exceção nominal ao tenant_admin", () => {
  const tenant = ROLE_PERMISSIONS.tenant_admin as readonly string[];
  assert.equal(tenant.filter((key) => key === KEY).length, 1);
  assert.equal(tenant.indexOf(KEY), tenant.indexOf("legacy_import:write") + 1);
  assert.equal((ROLE_PERMISSIONS.operator as readonly string[]).includes(KEY), false);
  assert.equal((ROLE_PERMISSIONS.super_admin as readonly string[]).includes(KEY), true);
  assert.equal((ROLE_PERMISSIONS.platform_admin as readonly string[]).includes(KEY), true);

  const census = JSON.parse(
    readFileSync(
      new URL("./fixtures/census-contracts/rbac/changes/b-leg-m14-projetor-m01-executor-rbac.json", import.meta.url),
      "utf8",
    ),
  ) as { operations: unknown[] };
  assert.deepEqual(census.operations, [
    { kind: "grant", role: "tenant_admin", permission: KEY, after: "legacy_import:write" },
  ]);
});
