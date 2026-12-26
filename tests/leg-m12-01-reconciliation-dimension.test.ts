import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = new URL("../prisma/migrations/20261228160000_add_m12_geography_reconciliation_dimension/migration.sql", import.meta.url);
test("01c0: CHECK transacional preserva as cinco dimensões e acrescenta geography", () => {
  const sql = readFileSync(migration, "utf8").replaceAll("\r\n", "\n");
  const statements = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();
  assert.match(statements, /^BEGIN;/);
  assert.match(statements, /COMMIT;$/);
  assert.match(statements, /DROP CONSTRAINT "legacy_reconciliation_results_dimension_check"/);
  assert.match(statements, /ADD CONSTRAINT "legacy_reconciliation_results_dimension_check"/);
  assert.deepEqual([...statements.matchAll(/'([^']+)'/g)].map((match) => match[1]), ["counts", "money", "fiscal", "media", "parity", "geography"]);
});
