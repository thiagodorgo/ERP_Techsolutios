import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107224200_legacy_user_permission_mapping";
const previousMigration = "20261201180000_add_legacy_user_reconciliation";

function readMigration(name: string): Promise<string> {
  return readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
}

test("mapeamento de permissões legadas reverte cada prefixo e preserva a linha antiga", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const [sql, previousSql] = await Promise.all([readMigration(migration), readMigration(previousMigration)]);
  const statements = splitStatements(sql);
  const body = statements.slice(1, -1);
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code, body.length], ["BEGIN", "COMMIT", 11]);

  const originalTable = splitStatements(previousSql).find(({ code }) =>
    code.startsWith('CREATE TABLE "legacy_user_reconciliations"'),
  );
  assert.ok(originalTable, "a tabela anterior vem do DDL original");

  const db = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 15_000 });
  await db.connect();
  try {
    await db.query("SET search_path TO pg_temp");
    await db.query(originalTable.text.replace("CREATE TABLE", "CREATE TEMP TABLE"));
    await db.query(`
      INSERT INTO legacy_user_reconciliations (
        tenant_id, source_system, source_table, source_key, status, reason, next_action,
        cutoff_at, business_timezone, historical_record_id, import_batch_id
      ) VALUES (
        gen_random_uuid(), 'legado', 'usuarios', 'prefixo', 'identity_pending', 'revisao', 'revisar',
        '2026-12-01T15:00:00Z', 'America/Sao_Paulo', gen_random_uuid(), gen_random_uuid()
      )
    `);

    const snapshot = async () => ({
      rows: (await db.query("SELECT * FROM pg_temp.legacy_user_reconciliations ORDER BY id")).rows,
      checks: (await db.query(`
        SELECT conname, pg_get_constraintdef(oid) AS definition, convalidated
        FROM pg_constraint
        WHERE conrelid = 'pg_temp.legacy_user_reconciliations'::regclass
        ORDER BY conname
      `)).rows,
    });
    const before = await snapshot();
    assert.equal(before.rows.length, 1);
    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query(statements[0].text);
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");
      assert.deepEqual(await snapshot(), before, `prefixo ${prefix}`);
    }

    await db.query(sql);
    const after = await snapshot();
    assert.deepEqual(after.rows, [{
      ...before.rows[0],
      legacy_profile_key: null,
      permission_mapping_version: null,
      permission_mapping_issue: null,
      mapped_role_keys: [],
      mapped_permission_keys: [],
      withheld_capabilities: [],
    }]);
    assert.equal(after.checks.length, before.checks.length + 5);
    assert.deepEqual(after.checks.filter(({ conname }) =>
      before.checks.some((old) => old.conname === conname),
    ), before.checks);
    await assert.rejects(db.query(`
      UPDATE legacy_user_reconciliations
      SET mapped_role_keys = ARRAY['legacy_consultation']
    `), { code: "23514", constraint: "legacy_user_reconciliations_mapping_coherence_chk" });
    await db.query(`
      UPDATE legacy_user_reconciliations
      SET mapped_role_keys = ARRAY['legacy_consultation'], permission_mapping_version = 'v1'
    `);
  } finally {
    await db.end();
  }
});
