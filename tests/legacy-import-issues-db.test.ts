import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  new URL("../prisma/migrations/20261201190000_add_legacy_import_issue/migration.sql", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("B-LEG-M14-06 banco: modelo é aditivo, transacional, tenant-first e RLS forçado", () => {
  assert.match(schema, /model LegacyImportIssue \{/);
  assert.match(schema, /@@unique\(\[tenant_id, import_batch_id, source_table, source_key_ref, issue_code\]/);
  assert.match(migration, /^--[^\n]*\nBEGIN;\n/);
  assert.match(migration, /CREATE TABLE "legacy_import_issues"/);
  assert.match(migration, /ALTER TABLE "legacy_import_issues" ENABLE ROW LEVEL SECURITY;/);
  assert.match(migration, /ALTER TABLE "legacy_import_issues" FORCE ROW LEVEL SECURITY;/);
  assert.match(migration, /USING \("tenant_id" = current_setting\('app\.current_tenant_id', true\)::uuid\)/);
  assert.match(migration, /WITH CHECK \("tenant_id" = current_setting\('app\.current_tenant_id', true\)::uuid\)/);
  assert.equal(/\b(?:DROP|TRUNCATE|RENAME)\b/i.test(migration), false);
  assert.match(migration, /\nCOMMIT;\s*$/);
});

test("B-LEG-M14-06 banco: dez códigos, decisão completa e concessão mínima ficam travados", () => {
  for (const code of [
    "DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE", "MISSING_MEDIA",
    "ORPHAN_PARENT", "UNKNOWN_CODE", "DUPLICATE_PERSON", "CREDENTIAL_REMOVED", "MONEY_UNEXPLAINED",
  ]) assert.match(migration, new RegExp(`'${code}'`));
  assert.match(migration, /"state" <> 'open' AND "resolution_note" IS NOT NULL/);
  assert.match(migration, /"resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL/);
  assert.match(migration, /"issue_code" <> 'MONEY_UNEXPLAINED' OR "severity" = 'blocking'/);
  assert.match(migration, /"issue_code" <> 'MONEY_UNEXPLAINED' OR "state" <> 'accepted'/);
  assert.match(migration, /p\.key IN \('legacy_import:read', 'legacy_import:read_holds'\) AND r\.key IN \('tenant_admin', 'finance'\)/);
  assert.match(migration, /p\.key = 'legacy_import:hold_resolve' AND r\.key = 'tenant_admin'/);
});
