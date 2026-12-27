// B-LEG-M02-15b-fix (PR-2) — drill da migração 20261230000000_legacy_m02_media_counters.
// Confere o texto da migração (RLS ENABLE + FORCE e uma política única) e, com banco, o catálogo
// real (`relrowsecurity`/`relforcerowsecurity` e a política por `app.current_tenant_id`).

import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION = "20261230000000_legacy_m02_media_counters";
const TABLE = "legacy_m02_media_counters";

const sqlPath = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const sql = readFileSync(sqlPath, "utf8").replace(/\r\n/g, "\n");

test(`B-LEG-M02-15b-fix T-FIX-M2: counters table has RLS enabled forced and one tenant policy`, () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");

  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "ENABLE ROW LEVEL SECURITY presente");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "FORCE ROW LEVEL SECURITY presente");
  assert.ok(sql.includes(`CREATE POLICY "${TABLE}_tenant_isolation" ON "${TABLE}"`), "CREATE POLICY único presente");
  assert.ok(sql.includes("app.current_tenant_id"), "política usa app.current_tenant_id");
  // Aditiva: nenhuma remoção, DELETE ou concessão de permissão.
  assert.ok(!sql.includes("DROP"), "sem DROP");
  assert.ok(!/DELETE\s+(FROM|TABLE)/i.test(sql), "sem DELETE FROM/TABLE");
  assert.ok(!sql.includes("role_permissions"), "sem role_permissions");
});

if (!connectionString) {
  test("B-LEG-M02-15b-fix migration drill exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.LOG_LEVEL = "silent";

  test(`B-LEG-M02-15b-fix T-FIX-M2: counters table RLS is enforced in the catalog`, async () => {
    const db = createPrismaClient(connectionString!);
    try {
      const relations = await db.$queryRawUnsafe<
        Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
      >(
        `SELECT relname, relrowsecurity, relforcerowsecurity
           FROM pg_class
          WHERE oid = '${TABLE}'::regclass`,
      );
      assert.deepEqual(relations, [
        { relname: TABLE, relrowsecurity: true, relforcerowsecurity: true },
      ]);

      const policies = await db.$queryRawUnsafe<
        Array<{ tablename: string; qual: string | null; with_check: string | null }>
      >(
        `SELECT tablename, qual, with_check FROM pg_policies
          WHERE schemaname = 'public' AND tablename = '${TABLE}'`,
      );
      assert.equal(policies.length, 1, "uma política única de isolamento por tenant");
      assert.match(policies[0]!.qual ?? "", /app\.current_tenant_id/);
      assert.match(policies[0]!.with_check ?? "", /app\.current_tenant_id/);
    } finally {
      await db.$disconnect();
    }
  });
}