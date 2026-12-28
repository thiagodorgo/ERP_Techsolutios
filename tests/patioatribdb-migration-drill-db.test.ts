import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107233100_yard_provider_assignments";

test("F3: a migração de atribuições reverte cada prefixo e reaplica", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const url = new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url);
  const statements = splitStatements(await readFile(url, "utf8"));
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  const body = statements.slice(1, -1);

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    const schema = `f3_drill_${randomUUID().replaceAll("-", "")}`;
    const assignmentTable = `${schema}.yard_provider_assignments`;
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query("SELECT set_config('search_path', $1, true)", [schema]);
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE yards (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE provider_connections (
        tenant_id uuid, id uuid, kind text, environment text,
        PRIMARY KEY (tenant_id, id, kind, environment)
      );
    `);

    const tableExists = async () => {
      const { rows } = await db.query<{ present: boolean }>(
        "SELECT to_regclass($1) IS NOT NULL AS present", [assignmentTable],
      );
      return rows[0]?.present;
    };

    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query("SAVEPOINT before_prefix");
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await db.query("ROLLBACK TO SAVEPOINT before_prefix");
      await db.query("RELEASE SAVEPOINT before_prefix");
      assert.equal(await tableExists(), false, `prefixo ${prefix} deixou a tabela`);
    }

    for (const statement of body) await db.query(statement.text);
    assert.equal(await tableExists(), true);
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
});
