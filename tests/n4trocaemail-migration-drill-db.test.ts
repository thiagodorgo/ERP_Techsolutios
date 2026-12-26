import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const NAMES = ["20261230000000_user_email_changes", "20261231000000_email_change_notice"] as const;
const connectionString = process.env.DATABASE_URL;

test("migrações da troca de e-mail: uma transação cada e nada destrutivo", () => {
  for (const name of NAMES) {
    const sql = readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
    assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\s*$/, name);
    assert.equal(sql.match(/\b(?:BEGIN|COMMIT);/g)?.length, 2, name);
    assert.doesNotMatch(sql, /\b(?:DROP|UPDATE|DELETE FROM|TRUNCATE)\b/i, name);
  }
});

if (!connectionString) {
  test("migrações da troca de e-mail exigem DATABASE_URL", { skip: "Executado no job backend-postgres." }, () => {});
} else {
  test("migrações da troca de e-mail: tabela, RLS forçada, vínculo à pessoa da organização e aviso opcional", async () => {
    const db = createPrismaClient(connectionString);
    try {
      const applied = await db.$queryRawUnsafe<Array<{ n: number }>>(
        "SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = ANY($1::text[]) AND finished_at IS NOT NULL", [...NAMES]);
      assert.equal(applied[0]?.n, 2);
      const rls = await db.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean; policies: number }>>(
        "SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies FROM pg_class c WHERE c.oid = 'public.user_email_changes'::regclass");
      assert.deepEqual(rls, [{ enabled: true, forced: true, policies: 1 }]);
      const fk = await db.$queryRawUnsafe<Array<{ def: string }>>(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.user_email_changes'::regclass AND contype = 'f'");
      assert.equal(fk.length, 1);
      assert.match(fk[0]!.def, /\(tenant_id, user_id\) REFERENCES users\(tenant_id, id\)/);
      const notice = await db.$queryRawUnsafe<Array<{ column_name: string; is_nullable: string }>>(
        "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_email_changes' AND column_name IN ('previous_email', 'notice_sent_at') ORDER BY 1");
      assert.deepEqual(notice, [{ column_name: "notice_sent_at", is_nullable: "YES" }, { column_name: "previous_email", is_nullable: "YES" }]);
    } finally {
      await db.$disconnect();
    }
  });
}
