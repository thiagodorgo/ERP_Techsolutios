import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const table = "payout_platform_margin_rules";
const migration = new URL(
  "../prisma/migrations/20270108085500_payout_platform_margin_rules/migration.sql",
  import.meta.url,
);

test("margem: rollback de cada prefixo da migração", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const sql = await readFile(migration, "utf8");
  const body = splitStatements(sql).slice(1, -1);
  const client = new Client({ connectionString });
  const schema = `margin_${randomUUID().replaceAll("-", "")}`;
  const tenant = randomUUID();
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    try {
      await client.query(`SET search_path TO ${schema}`);
      await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
      await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
      await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

      for (let prefix = 1; prefix <= body.length; prefix++) {
        await client.query("BEGIN");
        for (const statement of body.slice(0, prefix)) await client.query(statement.text);
        await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
        await client.query("ROLLBACK");
        const residue = await client.query(
          `SELECT to_regclass($1) AS relation, to_regprocedure($2) AS routine, (SELECT id FROM tenants) AS tenant`,
          [`${schema}.${table}`, `${schema}.${table}_guard_history()`],
        );
        assert.deepEqual(residue.rows, [{ relation: null, routine: null, tenant }], `prefixo ${prefix}`);
      }
    } finally {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});
