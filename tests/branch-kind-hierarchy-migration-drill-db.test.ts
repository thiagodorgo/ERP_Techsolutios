import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261202010000_add_branch_kind_hierarchy_uop";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

test("B-LEG-M12-04: migração aditiva tem transação, índices tenant-first e FKs compostas", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.match(sql, /ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'FILIAL'/);
  assert.match(sql, /"branches_tenant_id_kind_status_idx"[\s\S]*\("tenant_id", "kind", "status"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "parent_branch_id"\)[\s\S]*REFERENCES "branches"\("tenant_id", "id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "yard_id"\)[\s\S]*REFERENCES "yards"\("tenant_id", "id"\)/);
  assert.doesNotMatch(sql, /\bDROP\b/i);
});
