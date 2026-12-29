import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("T-11 · CA-11 · o model Yard exige branch_id e branch", () => {
  const model = schema.match(/^model Yard \{\r?\n([\s\S]*?)^\}/m)?.[1];
  assert.ok(model, "model Yard deve existir");
  assert.match(model, /^\s*branch_id\s+String\s+@db\.Uuid\s*$/m);
  assert.match(model, /^\s*branch\s+Branch\s+@relation\(fields: \[tenant_id, branch_id\], references: \[tenant_id, id\], onDelete: Restrict\)\s*$/m);
});

test("CA-10 · a migração faz somente a alteração transacional com lock_timeout", () => {
  const migrations = new URL("../prisma/migrations/", import.meta.url);
  const matches = readdirSync(migrations).filter((name) => /^\d{14}_yard_branch_required$/.test(name));
  assert.equal(matches.length, 1, "deve existir exatamente uma migração yard_branch_required");
  const sql = readFileSync(new URL(`${matches[0]}/migration.sql`, migrations), "utf8");
  assert.deepEqual(sql.split(";").map((statement) => statement.trim()).filter(Boolean), [
    "BEGIN",
    "SET LOCAL lock_timeout = '5s'",
    'ALTER TABLE "yards" ALTER COLUMN "branch_id" SET NOT NULL',
    "COMMIT",
  ]);
});
