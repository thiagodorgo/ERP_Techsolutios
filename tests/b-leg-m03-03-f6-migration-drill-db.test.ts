import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION_NAME = "20261219225500_m03_03_f6_author_cap_base";
const migration = readFileSync(new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url), "utf8");

test("T-F6-06-DB drill estático: migração é transacional, aditiva, sem backfill e com objetos nomeados", () => {
  assert.match(migration, /^BEGIN;/);
  assert.match(migration, /ADD COLUMN "cap_base_quantity" DECIMAL\(20,6\);/);
  assert.match(
    migration,
    /CHECK \(\s*"service_catalog_id" IS NULL\s+OR "informed_quantity" IS NULL\s+OR "cap_base_quantity" IS NOT NULL\s*\)\s+NOT VALID;/,
  );
  assert.match(migration, /NEW\."cap_base_quantity" IS DISTINCT FROM OLD\."cap_base_quantity"/);
  assert.match(migration, /CREATE TRIGGER "process_charges_cap_base_immutable"/);
  assert.doesNotMatch(migration, /UPDATE\s+public\."process_charges"/i, "não fabrica snapshot para legado");
  assert.match(migration, /COMMIT;\s*$/);
});
