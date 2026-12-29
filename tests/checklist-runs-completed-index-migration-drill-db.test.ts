import "dotenv/config";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION = "20270110143000_checklist_runs_completed_index";
const connectionString = process.env.DATABASE_URL;

test("a migração do índice das vistorias concluídas é aditiva e transacional", async () => {
  const sql = await readFile(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
  const statements = sql.split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(statements[0], "BEGIN;");
  assert.equal(statements.at(-1), "COMMIT;");
  assert.equal(statements.filter((line) => /^CREATE INDEX /.test(line)).length, 1);
  assert.doesNotMatch(sql, /\b(DROP|DELETE|TRUNCATE|ALTER|UPDATE)\b/i);
});

if (!connectionString) {
  test("o índice das vistorias concluídas exige DATABASE_URL e um PostgreSQL migrado", { skip: "Roda no job backend-postgres." });
} else {
  test("o índice existe, começa pela organização e está válido", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    try {
      const rows = await prisma.$queryRaw<{ definition: string; valid: boolean }[]>`
        SELECT pg_get_indexdef(indexrelid) AS definition, indisvalid AS valid
          FROM pg_index WHERE indexrelid = 'checklist_runs_tenant_id_completed_at_idx'::regclass`;
      assert.deepEqual(rows, [
        { definition: "CREATE INDEX checklist_runs_tenant_id_completed_at_idx ON public.checklist_runs USING btree (tenant_id, completed_at)", valid: true },
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });
}
