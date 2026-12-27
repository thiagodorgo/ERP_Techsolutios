import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "pg";

const MIGRATION = "20270105140050_group_manager_grant_origin";
const INDEX = "user_creation_log_tenant_id_group_manager_grant_id_idx";
const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
const statements = sql.split(";").map((statement) => statement.trim()).filter(Boolean);
const connectionString = process.env.DATABASE_URL;

async function catalog(client: Client) {
  const { rows } = await client.query(`
    SELECT
      (SELECT data_type || ' ' || is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'user_creation_log'
         AND column_name = 'group_manager_grant_id') AS column_definition,
      (SELECT indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'user_creation_log' AND indexname = $1) AS index_definition
  `, [INDEX]);
  return rows[0];
}

test("N9 · migração e cada prefixo falho preservam o registro legado", async () => {
  assert.ok(connectionString, "Defina DATABASE_URL para o PostgreSQL descartável");
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  const body = statements.slice(1, -1);
  assert.equal(body.length, 2);

  const databaseName = `n9_origem_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    try {
      const target = new URL(connectionString);
      target.pathname = `/${databaseName}`;
      const url = target.toString();
      const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        env: { ...process.env, DATABASE_URL: url },
        timeout: 900_000,
      });

      const client = new Client({ connectionString: url });
      await client.connect();
      try {
        const applied = {
          column_definition: "uuid YES",
          index_definition: `CREATE INDEX ${INDEX} ON public.user_creation_log USING btree (tenant_id, group_manager_grant_id)`,
        };
        assert.deepEqual(await catalog(client), applied);
        await client.query(`DROP INDEX "${INDEX}"`);
        await client.query('ALTER TABLE user_creation_log DROP COLUMN group_manager_grant_id');
        const before = { column_definition: null, index_definition: null };
        assert.deepEqual(await catalog(client), before);

        const tenantId = randomUUID();
        const email = "legado@example.invalid";
        await client.query("INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, 'Legado', now())", [tenantId, tenantId]);
        await client.query(
          "INSERT INTO user_creation_log (tenant_id, email_key, state) VALUES ($1, $2, 'concessao')",
          [tenantId, email],
        );
        const legacy = () => client.query(
          "SELECT seq, email_key, state FROM user_creation_log WHERE tenant_id = $1",
          [tenantId],
        ).then(({ rows }) => rows);
        const rowsBefore = await legacy();
        assert.equal(rowsBefore.length, 1);

        for (let length = 1; length <= body.length; length += 1) {
          await client.query(statements[0]!);
          for (const statement of body.slice(0, length)) await client.query(statement);
          await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
          await client.query("ROLLBACK");
          assert.deepEqual(await catalog(client), before, `prefixo ${length}`);
          assert.deepEqual(await legacy(), rowsBefore);
        }

        await client.query(sql);
        assert.deepEqual(await catalog(client), applied);
        assert.deepEqual(await legacy(), rowsBefore);
        const { rows } = await client.query(
          "SELECT group_manager_grant_id FROM user_creation_log WHERE tenant_id = $1",
          [tenantId],
        );
        assert.deepEqual(rows, [{ group_manager_grant_id: null }]);
      } finally {
        await client.end();
      }
    } finally {
      await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
});
