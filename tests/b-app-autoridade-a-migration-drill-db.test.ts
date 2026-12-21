import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

// B-APP-AUTORIDADE-a (C-11) — drill estrutural da migração da sessão móvel revogável da Autoridade.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261220143000_app_authority_mobile_sessions";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
const code = executable.join("\n");

test("B-APP-AUTORIDADE-a: migração aditiva, transacional, tenant-first e com RLS ENABLE+FORCE+POLICY", () => {
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.match(code, /CREATE TABLE "authority_mobile_sessions"/);
  assert.match(code, /CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_jti_key" ON "authority_mobile_sessions"\("tenant_id", "jti"\)/);
  assert.match(code, /CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_id_key" ON "authority_mobile_sessions"\("tenant_id", "id"\)/);
  assert.match(code, /FOREIGN KEY \("tenant_id"\) REFERENCES "tenants"\("id"\) ON DELETE RESTRICT/);
  assert.match(code, /ALTER TABLE "authority_mobile_sessions" ENABLE ROW LEVEL SECURITY;/);
  assert.match(code, /ALTER TABLE "authority_mobile_sessions" FORCE ROW LEVEL SECURITY;/);
  assert.match(code, /CREATE POLICY "authority_mobile_sessions_tenant_isolation"[\s\S]*USING \(tenant_id = NULLIF\(current_setting\('app.current_tenant_id', true\), ''\)::uuid\)[\s\S]*WITH CHECK/);
  assert.doesNotMatch(code, /\bDROP\b/i);
  assert.doesNotMatch(code, /\bALTER TABLE "(?!authority_mobile_sessions")/);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-APP-AUTORIDADE-a: drill real exige DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  test("B-APP-AUTORIDADE-a: aplica, reverte e reaplica a migração em schema isolado", async () => {
    const client = new pg.Client({ connectionString });
    const schema = `authority_mobile_drill_${randomUUID().replaceAll("-", "")}`;
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query('CREATE TABLE "tenants" ("id" UUID PRIMARY KEY)');
      await client.query(sql);
      assert.equal(await tableCount(client), 1);
      assert.deepEqual(await indexDefinitions(client), [
        "CREATE INDEX authority_mobile_sessions_tenant_id_revoked_at_idx ON authority_mobile_sessions USING btree (tenant_id, revoked_at)",
        "CREATE UNIQUE INDEX authority_mobile_sessions_pkey ON authority_mobile_sessions USING btree (id)",
        "CREATE UNIQUE INDEX authority_mobile_sessions_tenant_id_id_key ON authority_mobile_sessions USING btree (tenant_id, id)",
        "CREATE UNIQUE INDEX authority_mobile_sessions_tenant_id_jti_key ON authority_mobile_sessions USING btree (tenant_id, jti)",
      ].sort());
      await client.query('DROP TABLE "authority_mobile_sessions"');
      assert.equal(await tableCount(client), 0);
      await client.query(sql);
      assert.equal(await tableCount(client), 1);
      const [rls] = (
        await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class
           WHERE oid = '"${schema}"."authority_mobile_sessions"'::regclass`,
        )
      ).rows;
      assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });
    } finally {
      await client.query("RESET search_path");
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
}

async function tableCount(client: pg.Client): Promise<number> {
  const [row] = (
    await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_class WHERE oid = to_regclass('authority_mobile_sessions')",
    )
  ).rows;
  return row!.count;
}

async function indexDefinitions(client: pg.Client): Promise<string[]> {
  const result = await client.query<{ indexdef: string }>(
    `SELECT indexdef
     FROM pg_indexes
     WHERE schemaname = current_schema() AND tablename = 'authority_mobile_sessions'
     ORDER BY indexname`,
  );
  return result.rows
    .map((row) =>
      row.indexdef
        .replaceAll('"', "")
        .replace(/ ON [a-z0-9_]+\.authority_mobile_sessions /, " ON authority_mobile_sessions "),
    )
    .sort();
}
