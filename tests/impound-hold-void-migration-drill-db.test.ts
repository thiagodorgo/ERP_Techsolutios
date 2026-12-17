import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION = "20261217020000_impound_hold_void_and_revoke_admin_grants";
const sql = readFileSync(`prisma/migrations/${MIGRATION}/migration.sql`, "utf8");

test("T-12 migracao hold void e transacional e reconcilia somente os pares globais", () => {
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /DELETE FROM "role_permissions" rp USING "roles" r, "permissions" p/);
  assert.match(sql, /r\."tenant_id" IS NULL/);
  assert.match(sql, /r\."key" IN \('super_admin', 'platform_admin', 'tenant_admin'\)/);
  assert.match(sql, /p\."key" IN \('impound:void', 'release:revert'\)/);
  assert.doesNotMatch(sql, /\b(?:DROP TABLE|TRUNCATE)\b/i);
});

test("T-12DB objetos hold void tem indices e RLS pelo nome e definicao integral", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const indexes = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN
       ('impound_void_actions_tenant_actor_action_key', 'impound_holds_one_active_per_process_key') ORDER BY indexname`,
    );
    const normalize = (definition: string) => definition.replace(/\s+/g, " ").replace(/\bpublic\./g, "").trim();
    assert.deepEqual(indexes.map((row) => [row.indexname, normalize(row.indexdef)]), [
      ["impound_holds_one_active_per_process_key", "CREATE UNIQUE INDEX impound_holds_one_active_per_process_key ON impound_holds USING btree (tenant_id, process_id) WHERE (released_at IS NULL)"],
      ["impound_void_actions_tenant_actor_action_key", "CREATE UNIQUE INDEX impound_void_actions_tenant_actor_action_key ON impound_void_actions USING btree (tenant_id, actor_id, client_action_id)"],
    ]);
    const tables = await db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('impound_holds', 'impound_void_actions') ORDER BY relname`,
    );
    assert.deepEqual(tables, [
      { relname: "impound_holds", relrowsecurity: true, relforcerowsecurity: true },
      { relname: "impound_void_actions", relrowsecurity: true, relforcerowsecurity: true },
    ]);
  } finally {
    await db.$disconnect();
  }
});
