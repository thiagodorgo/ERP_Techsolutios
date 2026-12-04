import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261203120000_add_impound_entry_sector_uop";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

// B-LEG-M12-12 — drill da migração aditiva do setor/filial e da UOP da entrada manual.
// O guard de transação (scripts/migration-transaction-guard.mjs) exige este nome citado num drill.
test("B-LEG-M12-12: migração da entrada é aditiva, transacional e com FK tenant-first", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  assert.match(sql, /ALTER TABLE "impound_processes"[\s\S]*ADD COLUMN "branch_id" UUID[\s\S]*ADD COLUMN "uop_id" UUID/);
  assert.match(sql, /"impound_processes_tenant_id_branch_id_fkey"[\s\S]*FOREIGN KEY \("tenant_id", "branch_id"\)[\s\S]*REFERENCES "branches"\("tenant_id", "id"\)/);
  assert.match(sql, /"impound_processes_tenant_id_uop_id_fkey"[\s\S]*FOREIGN KEY \("tenant_id", "uop_id"\)[\s\S]*REFERENCES "branches"\("tenant_id", "id"\)/);
  assert.match(sql, /CREATE INDEX "impound_processes_tenant_id_branch_id_idx"[\s\S]*\("tenant_id", "branch_id"\)/);
  assert.match(sql, /CREATE INDEX "impound_processes_tenant_id_uop_id_idx"[\s\S]*\("tenant_id", "uop_id"\)/);
  assert.doesNotMatch(sql, /\bDROP\b/i);
  assert.doesNotMatch(sql, /\bALTER COLUMN\b/i);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
});
