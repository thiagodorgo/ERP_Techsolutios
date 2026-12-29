import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270110135000_provider_change_requests";
const table = "provider_change_requests";
const constraints = [
  "action_key", "applied_ck", "basis_ck", "connection_ck", "connection_fkey", "credential_ck", "decider_fkey", "environment_ck",
  "expiry_ck", "group_manager_ck", "hash_ck", "kind_ck", "operation_ck", "pending_secret_ck", "pkey", "proposer_fkey", "reason_ck",
  "second_user_ck", "status_ck", "tenant_id_fkey", "tenant_id_id_key", "value_mac_ck", "window_ck", "yards_ck",
].map(name => `${table}_${name}`);

test("F3b: a migração dos pedidos reverte cada prefixo, reaplica e grava os nomes e os textos combinados", async () => {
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
    const schema = `f3b_drill_${randomUUID().replaceAll("-", "")}`;
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query("SELECT set_config('search_path', $1, true)", [schema]);
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE users (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE provider_connections (
        tenant_id uuid, id uuid, kind text, environment text,
        PRIMARY KEY (tenant_id, id, kind, environment)
      );
    `);
    const texts = async (sql: string) => (await db.query<{ value: string }>(sql, [`${schema}.${table}`])).rows.map(row => row.value);
    const tableExists = async () => (await texts("SELECT to_regclass($1)::text AS value"))[0] !== null;

    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query("SAVEPOINT before_prefix");
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await db.query("ROLLBACK TO SAVEPOINT before_prefix");
      await db.query("RELEASE SAVEPOINT before_prefix");
      assert.equal(await tableExists(), false, `prefixo ${prefix} deixou a tabela`);
    }
    for (const statement of body) await db.query(statement.text);
    assert.equal(await tableExists(), true);

    // Só as restrições com nome próprio: o PostgreSQL 18 também lista cada NOT NULL.
    assert.deepEqual(await texts(`SELECT conname AS value FROM pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('p', 'u', 'f', 'c') ORDER BY conname COLLATE "C"`), constraints);
    const definition = async (name: string) => (await texts(`SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname = '${table}_${name}'`))[0];
    for (const [name, columns] of [
      ["connection_fkey", "(tenant_id, connection_id, kind, environment)"], ["proposer_fkey", "(tenant_id, proposed_by)"],
      ["decider_fkey", "(tenant_id, decided_by)"],
    ]) {
      const text = await definition(name);
      assert.ok(text.startsWith(`FOREIGN KEY ${columns} REFERENCES `), text);
      assert.match(text, /ON DELETE RESTRICT/);
    }
    assert.match(await definition("expiry_ck"), /expires_at = \(proposed_at \+ '(24:00:00|1 day)'::interval\)/);

    const index = (await texts(`SELECT pg_get_indexdef(indexrelid) AS value FROM pg_index
      WHERE indrelid = $1::regclass AND indexrelid::regclass::text LIKE '%one_pending_key%'`))[0];
    assert.match(index, /^CREATE UNIQUE INDEX .*\(tenant_id, operation, connection_id, COALESCE\(credential_kind, ''::text\)\) WHERE /);
    const where = index.slice(index.indexOf(" WHERE "));
    for (const part of ["status = 'pending'::text", "connection_id IS NOT NULL", "operation <> 'assign_yards'::text"]) {
      assert.ok(where.includes(part), `${part} falta em ${where}`);
    }

    assert.deepEqual(await texts(`SELECT relrowsecurity::text || ' ' || relforcerowsecurity::text AS value FROM pg_class
      WHERE oid = $1::regclass`), ["true true"]);
    const policies = await texts(`SELECT polname || ' ' || pg_get_expr(polqual, polrelid) || ' ' || pg_get_expr(polwithcheck, polrelid) AS value
      FROM pg_policy WHERE polrelid = $1::regclass`);
    assert.equal(policies.length, 1);
    assert.equal(policies[0].split("app.current_tenant_id").length, 3, "leitura e escrita usam a organização do contexto");

    await db.query(`DROP TABLE ${table}`);
    assert.equal(await tableExists(), false, "a volta manual documentada remove tudo");
    for (const statement of body) await db.query(statement.text);
    assert.equal(await tableExists(), true, "a migração reaplica depois da volta");
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
});
