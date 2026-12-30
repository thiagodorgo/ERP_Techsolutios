import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import pg from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// G6 / T-38: execute the migration from disk in an isolated, rolled-back schema.
const migrationName = "20261206130000_m03_03d_charge_comments";
const sql = readFileSync(new URL(`../prisma/migrations/${migrationName}/migration.sql`, import.meta.url), "utf8");
const statements = splitStatements(sql);
const connectionString = process.env.DATABASE_URL;

test("T-38 drill: migration has one transactional envelope", () => {
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  assert.equal(statements.filter((statement) => statement.code === "BEGIN" || statement.code === "COMMIT").length, 2);
});

if (!connectionString) {
  test("T-38 drill requires DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  test("T-38 drill: executes SQL and verifies full catalog definitions", async () => {
    const client = new pg.Client({ connectionString });
    const schema = `m0303d_${randomUUID().replaceAll("-", "")}`;
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      for (const table of ["tenants", "impound_processes", "process_charges", "users"]) {
        if (table === "tenants") {
          await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
        } else {
          await client.query(`CREATE TABLE ${table} (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))`);
        }
      }
      for (const statement of statements.slice(1, -1)) await client.query(statement.text);

      const table = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass", [`${schema}.process_charge_comments`]);
      assert.deepEqual(table.rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
      const trigger = await client.query<{ name: string; definition: string }>(
        "SELECT tgname AS name, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal",
        [`${schema}.process_charge_comments`],
      );
      assert.deepEqual(trigger.rows, [{
        name: "process_charge_comments_block_mutation",
        definition: `CREATE TRIGGER process_charge_comments_block_mutation BEFORE DELETE OR UPDATE ON ${schema}.process_charge_comments FOR EACH ROW EXECUTE FUNCTION block_process_charge_comment_mutation()`,
      }]);
      const checks = await client.query<{ name: string; definition: string }>(
        "SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'",
        [`${schema}.process_charge_comments`],
      );
      assert.deepEqual(checks.rows, [{ name: "process_charge_comments_body_chk", definition: "CHECK (((char_length(body) >= 1) AND (char_length(body) <= 2000)))" }]);
      const indexes = await client.query<{ indexname: string; indexdef: string }>(
        "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'process_charge_comments' ORDER BY indexname",
        [schema],
      );
      assert.deepEqual(indexes.rows, [
        { indexname: "process_charge_comments_pkey", indexdef: `CREATE UNIQUE INDEX process_charge_comments_pkey ON ${schema}.process_charge_comments USING btree (id)` },
        { indexname: "process_charge_comments_tenant_id_charge_id_idx", indexdef: `CREATE INDEX process_charge_comments_tenant_id_charge_id_idx ON ${schema}.process_charge_comments USING btree (tenant_id, charge_id)` },
        { indexname: "process_charge_comments_tenant_id_id_key", indexdef: `CREATE UNIQUE INDEX process_charge_comments_tenant_id_id_key ON ${schema}.process_charge_comments USING btree (tenant_id, id)` },
        { indexname: "process_charge_comments_tenant_id_process_id_created_at_idx", indexdef: `CREATE INDEX process_charge_comments_tenant_id_process_id_created_at_idx ON ${schema}.process_charge_comments USING btree (tenant_id, process_id, created_at)` },
      ]);
      const tenantId = randomUUID();
      const processId = randomUUID();
      const authorId = randomUUID();
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      await client.query("INSERT INTO tenants(id) VALUES ($1)", [tenantId]);
      await client.query("INSERT INTO impound_processes(tenant_id,id) VALUES ($1,$2)", [tenantId, processId]);
      await client.query("INSERT INTO users(tenant_id,id) VALUES ($1,$2)", [tenantId, authorId]);
      await client.query("INSERT INTO process_charge_comments(tenant_id,process_id,author_user_id,body) VALUES ($1,$2,$3,'original')", [tenantId, processId, authorId]);
      await assert.rejects(client.query("UPDATE process_charge_comments SET body = 'edited'"), { code: "23514" });
      await client.query("ROLLBACK");
      const rolledBack = await client.query<{ fn: string | null }>("SELECT to_regprocedure($1)::text AS fn", [`${schema}.block_process_charge_comment_mutation()`]);
      assert.deepEqual(rolledBack.rows, [{ fn: null }]);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
}
