import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Client } from "pg";

const migration = new URL("../prisma/migrations/20270120370100_tracking_retention_runs/migration.sql", import.meta.url);

test("K01-DB-01 · registro da guarda de 90 dias: falha em qualquer prefixo não deixa resto; ida, volta e ida", async () => {
  const sql = await readFile(migration, "utf8");
  const statements = sql.replace(/^--.*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
  assert.equal(statements.shift(), "BEGIN");
  assert.equal(statements.pop(), "COMMIT");
  assert.equal(statements.length, 6);

  const schema = "trc_retention_" + randomUUID().replaceAll("-", "");
  const relation = `${schema}.tracking_retention_runs`;
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "Este teste exige o Postgres do CI.");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query("CREATE SCHEMA " + schema);
    await client.query("SET search_path TO " + schema);
    await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    const exists = async () =>
      (await client.query("SELECT to_regclass($1) IS NOT NULL AS found", [relation])).rows[0].found as boolean;

    for (let prefix = 1; prefix <= statements.length; prefix++) {
      await client.query("BEGIN");
      for (const statement of statements.slice(0, prefix)) await client.query(statement);
      assert.equal(await exists(), true, `prefixo ${prefix}: a tabela nasce dentro da transação`);
      await assert.rejects(client.query("SELECT 1/0"), { code: "22012" });
      await client.query("ROLLBACK");
      assert.equal(await exists(), false, `prefixo ${prefix}: sobrou resto`);
    }

    const assertShape = async () => {
      const { rows } = await client.query(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = to_regclass($1)", [relation],
      );
      assert.deepEqual(rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
      const policies = await client.query(
        "SELECT policyname FROM pg_policies WHERE schemaname = $1 AND tablename = 'tracking_retention_runs'", [schema],
      );
      assert.deepEqual(policies.rows, [{ policyname: "tracking_retention_runs_tenant_isolation" }]);
    };
    await client.query(sql);
    await assertShape();
    await client.query("BEGIN; DROP TABLE tracking_retention_runs; COMMIT;");
    assert.equal(await exists(), false);
    await client.query(sql);
    await assertShape();
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally {
      await client.end();
    }
  }
});
