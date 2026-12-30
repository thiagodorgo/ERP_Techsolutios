import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// Ensaio da migração `20270117093700_historical_record_versions`: volta de cada prefixo, ida, versão imutável e a volta
// escrita no fim do arquivo. Tudo num schema próprio, descartado ao final.
const migration = new URL("../prisma/migrations/20270117093700_historical_record_versions/migration.sql", import.meta.url);

test("versões da origem: prefixos, ida, imutabilidade e volta escrita", { skip: process.env.DATABASE_URL ? false : "backend-postgres fornece banco migrado" }, async () => {
  const sql = (await readFile(migration, "utf8")).replaceAll("\r\n", "\n");
  const body = splitStatements(sql).slice(1, -1);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const schema = `versoes_${randomUUID().replaceAll("-", "")}`;
  const [tenant, record, batch] = [randomUUID(), randomUUID(), randomUUID()];
  const state = async () => (await client.query(
    `SELECT to_regclass($1) AS relation, to_regprocedure($2) AS routine,
            (SELECT count(*)::int FROM information_schema.columns
             WHERE table_schema = $3 AND table_name = 'legacy_billed_period_checks' AND column_name = 'evidence_version_seen') AS seen`,
    [`${schema}.historical_record_versions`, `${schema}.historical_record_versions_guard_history()`, schema],
  )).rows[0];
  const clean = { relation: null, routine: null, seen: 0 };
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await client.query("CREATE TABLE historical_records (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id))");
    await client.query("CREATE TABLE legacy_import_batches (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id))");
    await client.query("CREATE TABLE legacy_billed_period_checks (id uuid PRIMARY KEY)");
    await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
    await client.query("INSERT INTO historical_records VALUES ($1, $2)", [record, tenant]);
    await client.query("INSERT INTO legacy_import_batches VALUES ($1, $2)", [batch, tenant]);
    await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

    for (let prefix = 1; prefix <= body.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of body.slice(0, prefix)) await client.query(statement.text);
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      await client.query("ROLLBACK");
      assert.deepEqual(await state(), clean, `prefixo ${prefix}`);
    }

    await client.query(sql);
    assert.equal((await state()).seen, 1);
    const insert = "INSERT INTO historical_record_versions (tenant_id, historical_record_id, payload, payload_schema_version, integrity_sha256, import_batch_id) VALUES ($1, $2, '{}', 'conferencia_evidencia@1', $3, $4)";
    await client.query(insert, [tenant, record, "a".repeat(64), batch]);
    await assert.rejects(client.query(insert, [tenant, record, "curto", batch]), { code: "23514" });
    await assert.rejects(client.query(insert, [tenant, randomUUID(), "a".repeat(64), batch]), { code: "23503" });
    for (const statement of ["UPDATE historical_record_versions SET payload = '[]'", "DELETE FROM historical_record_versions"]) {
      await assert.rejects(client.query(statement), /historical_record_version_immutable/);
    }

    const rollback = sql.slice(sql.indexOf("-- ROLLBACK")).split("\n").slice(1).map((line) => line.replace(/^-- ?/, "")).join("\n");
    await client.query(rollback);
    assert.deepEqual(await state(), clean, "volta escrita");
  } finally {
    await client.query("ROLLBACK");
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  }
});
