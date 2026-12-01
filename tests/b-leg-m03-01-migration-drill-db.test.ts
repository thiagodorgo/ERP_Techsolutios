import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "20261201200000_add_m03_access_contract";
const migration = fs.readFileSync(path.join(ROOT, "prisma", "migrations", PREFIX, "migration.sql"), "utf8");

test("B-LEG-M03-01 migration drill: transação e catálogo idempotente", () => {
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /^COMMIT;/m);
  assert.match(migration, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(migration, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  for (const key of [
    "charging:project",
    "charging:reverse_settlement",
    "impound_payments:cancel",
    "impound_payments:read",
    "impound_payments:requery",
    "screen:billing_catalog",
    "screen:financial_receipt_detail",
    "screen:impound_charges",
    "screen:impound_online_payment",
    "screen:impound_settlement",
    "screen:owner_portal_payment",
  ]) {
    assert.match(migration, new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), key);
  }
});

test("B-LEG-M03-01 migration drill: autoridade não conserva quitação", () => {
  assert.match(migration, /DELETE FROM role_permissions/);
  assert.match(migration, /legacy_unit_authority_manager/);
  assert.match(migration, /p\.key = 'charging:settle'/);
  const authorityGrant = migration.match(/\('legacy_unit_authority_manager', '([^']+)'\)/)?.[1] ?? "";
  assert.doesNotMatch(authorityGrant, /charging:settle|charging:online_payment|charging:reverse_settlement|impound_payments:cancel/);
});
