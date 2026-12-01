import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201200000_add_user_access_scopes";
const migration = fs.readFileSync(
  path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"),
  "utf8",
);

test("B-LEG-M11-04 migration drill: transação, forma exata e tenant-first", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /user_access_scopes_exact_scope_check/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "user_id"\)/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "branch_id"\)/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "yard_id"\)/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "team_id"\)/);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "jurisdiction_profile_id"\)/);
});

test("B-LEG-M11-04 migration drill: RLS FORCE e organização explícita", () => {
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\('app\.current_tenant_id'/);
  assert.match(migration, /scope_type" = 'ORGANIZATION'/);
  assert.match(migration, /user_access_scopes_org_key/);
});
