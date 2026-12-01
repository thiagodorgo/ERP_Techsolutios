import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201190000_add_user_permission_grants";
const migration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"), "utf8");

test("B-LEG-M11-03 migration drill: transação, tenant-first, RLS e catálogo idempotente", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /FOREIGN KEY \("tenant_id", "user_id"\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\('app\.current_tenant_id'/);
  assert.match(migration, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(migration, /legacy_unit_authority_manager[\s\S]+DELETE FROM role_permissions/);
  assert.match(migration, /p\.key = 'charging:online_payment'/);
});

test("B-LEG-M11-03 migration drill: revogação é lógica e validade é consistente", () => {
  assert.match(migration, /"revoked_at" TIMESTAMPTZ/);
  assert.match(migration, /"effect" IN \('allow', 'deny'\)/);
  assert.match(migration, /"expires_at" IS NULL OR "expires_at" > "starts_at"/);
  assert.doesNotMatch(migration, /DELETE FROM "user_permission_grants"/);
});
