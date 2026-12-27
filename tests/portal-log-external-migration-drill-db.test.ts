import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const migration = "20270105110000_portal_log_external";
const directory = new URL("../prisma/migrations/", import.meta.url);
const sql = readFileSync(new URL(`${migration}/migration.sql`, directory), "utf8");
const oldPortal = readFileSync(new URL("20260847000000_add_portal_access_log/migration.sql", directory), "utf8");
const oldAction = readFileSync(new URL("20261227200000_authority_credential_access_link/migration.sql", directory), "utf8");
const databaseUrl = process.env.DATABASE_URL;

test("T-10 falha após reescrever os dois CHECKs restaura os textos anteriores", { skip: !databaseUrl }, async () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /^COMMIT;$/m);
  const prefix = sql.slice("BEGIN;".length, sql.indexOf("COMMIT;"));
  const portal = oldPortal.match(/ADD CONSTRAINT "portal_access_logs_portal_chk" CHECK [^;]+;/)?.[0];
  const action = oldAction.match(/ADD CONSTRAINT "portal_access_logs_action_chk" CHECK [^;]+;/)?.[0];
  assert(portal && action);

  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query("BEGIN");
    // A tabela temporária mantém o DDL da migração sob teste isolado do catálogo compartilhado.
    await db.query("CREATE TEMP TABLE portal_access_logs (portal text NOT NULL, action text NOT NULL)");
    await db.query(`ALTER TABLE portal_access_logs ${portal}`);
    await db.query(`ALTER TABLE portal_access_logs ${action}`);
    const definitions = async () => (await db.query(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'pg_temp.portal_access_logs'::regclass
      ORDER BY conname
    `)).rows;
    const before = await definitions();
    assert.deepEqual(before.map(({ name }) => name), ["portal_access_logs_action_chk", "portal_access_logs_portal_chk"]);
    await db.query("SAVEPOINT before_migration");
    await db.query(prefix);
    const after = await definitions();
    for (const [index, value] of ["EXTERNAL_STATUS_QUERIED", "EXTERNAL"].entries()) {
      assert.notEqual(after[index].definition, before[index].definition);
      assert(after[index].definition.includes(`'${value}'::text`));
    }
    await assert.rejects(db.query("SELECT * FROM pg_temp.n9_external_drill_missing"), { code: "42P01" });
    await db.query("ROLLBACK TO SAVEPOINT before_migration");
    assert.deepEqual(await definitions(), before);
    await db.query(prefix);
    assert.deepEqual(await definitions(), after);
  } finally {
    try { await db.query("ROLLBACK"); } finally { await db.end(); }
  }
});
