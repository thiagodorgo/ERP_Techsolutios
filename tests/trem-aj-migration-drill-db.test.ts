import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = (name: string) => readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");

// Estrutura inteira e dados do esquema do ensaio: se a falha no meio deixar qualquer resto, a comparação acusa.
async function snapshot(db: Client, schema: string, tables: readonly string[]) {
  const { rows } = await db.query(`
    SELECT 'coluna' AS kind, c.relname || '.' || a.attname AS name,
      concat_ws('|', format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)) AS definition
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = $1::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'restricao', p.conname, pg_get_constraintdef(p.oid) FROM pg_constraint p
    WHERE p.connamespace = $1::regnamespace AND p.contype <> 't'
    UNION ALL
    SELECT 'gatilho', t.tgname, t.tgenabled::text || '|' || pg_get_triggerdef(t.oid) FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    UNION ALL
    SELECT 'funcao', p.proname, pg_get_functiondef(p.oid) FROM pg_proc p WHERE p.pronamespace = $1::regnamespace
    ORDER BY 1, 2, 3`, [schema]);
  const data: unknown[] = [];
  for (const table of tables) {
    data.push((await db.query(`SELECT to_jsonb(t)::text AS line FROM ${table} t ORDER BY 1`)).rows);
  }
  return { rows, data };
}

async function drill(name: string, tables: readonly string[], prepare: (db: Client) => Promise<void>, verify: (db: Client) => Promise<void>) {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "Este teste exige o Postgres do CI.");
  const sql = await migration(name);
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  const body = statements.slice(1, -1);
  assert.ok(body.length >= 2);

  const schema = `trem_aj_${randomUUID().replaceAll("-", "")}`;
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET search_path TO ${schema}`);
    await prepare(db);
    const before = await snapshot(db, schema, tables);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query("BEGIN");
      try {
        for (const { text } of body.slice(0, prefix)) await db.query(text);
        await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      } finally {
        await db.query("ROLLBACK");
      }
      assert.deepEqual(await snapshot(db, schema, tables), before, `prefixo ${prefix}: sobrou resto`);
    }
    await db.query(sql);
    assert.notDeepEqual(await snapshot(db, schema, tables), before, "a migração inteira muda o esquema do ensaio");
    await verify(db);
  } finally {
    try {
      await db.query("ROLLBACK");
      await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await db.end();
    }
  }
}

test("TREM-AJ-DB-01 · guarda de cinco anos dos acessos a dados pessoais: falha no meio não deixa resto", async () => {
  await drill("20270120080100_m08_party_access_retention", ["party_data_access_logs"], async (db) => {
    const foundation = await migration("20261202010000_add_parties_foundation");
    const table = foundation.match(/CREATE TABLE "party_data_access_logs" \([\s\S]*?\n\);/)?.[0];
    const appendOnly = foundation.split(/\r?\n/).filter((line) =>
      line.startsWith("CREATE OR REPLACE FUNCTION parties_append_only_block_mutation()")
      || line.startsWith('CREATE TRIGGER "party_data_access_logs_block_mutation"'));
    assert.ok(table);
    assert.equal(appendOnly.length, 2);
    await db.query(table);
    for (const line of appendOnly) await db.query(line);
    await db.query(`INSERT INTO party_data_access_logs (tenant_id, party_id, actor_id, field_class, purpose, accessed_at)
      VALUES ($1::uuid, $2::uuid, $3::uuid, 'PERSONAL_DATA', 'party_detail', '2024-02-29T12:00:00Z')`,
    [randomUUID(), randomUUID(), randomUUID()]);
  }, async (db) => {
    const { rows } = await db.query(
      "SELECT legal_basis, retention_until = '2029-02-28T12:00:00Z'::timestamptz AS five_years FROM party_data_access_logs",
    );
    assert.deepEqual(rows, [{ legal_basis: "LEGAL_OBLIGATION", five_years: true }]);
    await assert.rejects(db.query("UPDATE party_data_access_logs SET purpose = 'x'"), { code: "23001" });
    await assert.rejects(db.query("DELETE FROM party_data_access_logs"), { code: "23001" });
  });
});

test("TREM-AJ-DB-02 · Financeiro consulta a ficha: falha no meio não deixa concessão pela metade", async () => {
  await drill("20270120470100_finance_process_read", ["permissions", "role_permissions"], async (db) => {
    await db.query(`
      CREATE TABLE permissions (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, key text UNIQUE NOT NULL, description text);
      CREATE TABLE roles (id text PRIMARY KEY, key text NOT NULL, tenant_id text);
      CREATE TABLE role_permissions (role_id text REFERENCES roles(id), permission_id integer REFERENCES permissions(id), UNIQUE (role_id, permission_id));
      INSERT INTO permissions (key) VALUES ('charging:read');
      INSERT INTO roles (id, key, tenant_id) VALUES
        ('finance', 'finance', NULL), ('legacy_finance', 'legacy_finance', NULL),
        ('operator', 'operator', NULL), ('finance-da-organizacao', 'finance', 'organizacao');
    `);
  }, async (db) => {
    const { rows } = await db.query(`
      SELECT rp.role_id AS role, array_agg(p.key ORDER BY p.key) AS keys
      FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id GROUP BY rp.role_id ORDER BY rp.role_id`);
    const keys = ["charging:read", "impound:read", "screen:impound_charges"];
    assert.deepEqual(rows, [{ role: "finance", keys }, { role: "legacy_finance", keys }]);
  });
});
