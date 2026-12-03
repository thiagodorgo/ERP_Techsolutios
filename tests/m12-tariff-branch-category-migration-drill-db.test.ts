import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261202230000_add_m12_tariff_branch_category";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

test("B-LEG-M12-05: migração aditiva liga tarifa à filial e categoria ao processo", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.match(sql, /ALTER TABLE "price_tables"[\s\S]*ADD COLUMN "branch_id" UUID/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "branch_id"\)[\s\S]*REFERENCES "branches"\("tenant_id", "id"\)/);
  assert.match(sql, /"price_tables_tenant_id_status_branch_id_scope_vehicle_category_idx"[\s\S]*\("tenant_id", "status", "branch_id", "scope", "vehicle_category"\)/);
  assert.match(sql, /ALTER TABLE "impound_processes"[\s\S]*ADD COLUMN "vehicle_category" TEXT/);
  assert.doesNotMatch(sql, /\bDROP\b/i);
});
